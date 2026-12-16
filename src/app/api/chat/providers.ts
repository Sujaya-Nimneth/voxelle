import { getMockResponse, toolDefinitions, toGeminiToolDeclarations } from '../../../lib/tools.ts';
import { executeToolCall, type ToolExecutionResult } from '../../../lib/toolExecutors.ts';
import {
  buildSystemPrompt,
  extractGeminiParts,
  toGeminiContents,
  type GeminiContent,
  type GeminiPart,
  type GeminiTurnItem,
  type RawGeminiCandidate,
} from '../../../lib/providerHelpers.ts';
import type { Message, ToolCall, ChatStreamEvent } from '@/types/types';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Parses an upstream SSE body (`data: {json}` lines), yielding each payload.
async function* parseSse(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() + '\n' : decoder.decode(value, { stream: true });

      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload) yield payload;
      }
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
}

// ─── Tool execution (server-side, shared by every provider path) ───

function toolArgs(input: unknown): ToolCall['arguments'] {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const entries = Object.entries(input);
  if (entries.some(([, value]) => !['string', 'boolean', 'number'].includes(typeof value))) return {};
  return Object.fromEntries(entries);
}

interface ExecutedTool {
  call: ToolCall;
  result: ToolExecutionResult;
}

// Emits the announce/execute/report event trio for each tool call. Execution
// happens on the server so results are real (or honestly simulated) and the
// model can be told what actually happened. Populates `executedOut` as it
// runs so callers can feed the same outcomes into the round-trip.
async function* emitToolExecution(
  toolCalls: ToolCall[],
  executedOut: ExecutedTool[],
  timeZone?: string,
): AsyncGenerator<ChatStreamEvent> {
  for (const call of toolCalls) {
    yield { type: 'tool', toolCall: { ...call, status: 'executing' } };
    const result = executeToolCall(call, { timeZone });
    executedOut.push({ call, result });
    yield {
      type: 'tool_result',
      toolCallId: call.id,
      ok: result.ok,
      message: result.message,
      ics: result.ics,
      simulated: result.simulated,
    };
  }
}

function terminalEvent(reason?: string): ChatStreamEvent {
  if (!reason) return { type: 'error', message: 'Provider stream ended early.' };
  return { type: 'done', finishReason: reason };
}

export function createProviders(
  env: Record<string, string | undefined>,
  fetch: typeof globalThis.fetch,
  hasImage = false,
) {
  const GEMINI_API_KEY = env.GEMINI_API_KEY || '';
  const GEMINI_MODEL = env.GEMINI_MODEL || 'gemini-3.6-flash';
  const GROQ_API_KEY = env.GROQ_API_KEY || '';
  const GROQ_MODEL = env.GROQ_MODEL || 'llama-3.3-70b-versatile';

  // ─── Mock Handler (demo mode / degraded fallback) ───

  async function* streamMock(
    messages: Message[],
    degraded: boolean,
    degradedReason?: string,
    timeZone?: string,
  ): AsyncGenerator<ChatStreamEvent> {
    const lastUserMessage = [...messages].reverse().find((m) => m.role === 'user');

    const result = lastUserMessage
      ? getMockResponse(lastUserMessage.content)
      : {
          response: "Hello! I'm Voxelle, your ambient voice AI co-pilot. How can I help you?",
          toolCalls: undefined,
        };

    yield {
      type: 'meta',
      provider: 'mock',
      model: 'demo engine',
      degraded,
      reason: degradedReason,
      notice: hasImage ? 'Demo mode cannot inspect images.' : undefined,
    };

    const executed: ExecutedTool[] = [];
    if (result.toolCalls) {
      // Demo mode runs the same server-side executors as live providers — the
      // .ics download, math evaluation, and world clock in demo mode are real.
      for await (const event of emitToolExecution(result.toolCalls, executed, timeZone)) {
        yield event;
      }
    }

    const responseText =
      executed.map((e) => e.result.message).join(' ') ||
      result.response ||
      "I'm ready when you are.";

    // Stream in small word groups so demo mode feels like live generation
    const words = responseText.split(' ');
    for (let i = 0; i < words.length; i += 3) {
      const isLastGroup = i + 3 >= words.length;
      yield {
        type: 'delta',
        text: words.slice(i, 3 + i).join(' ') + (isLastGroup ? '' : ' '),
      };
      await sleep(30);
    }

    yield { type: 'done' };
  }

  // ─── Gemini Handler (Google AI Studio, SSE streaming) ───

  class ProviderHttpError extends Error {
    status: number;
    constructor(provider: string, status: number) {
      super(provider + ' HTTP ' + status);
      this.status = status;
    }
  }

  const GEMINI_SYSTEM_INSTRUCTION = `You are Voxelle, a helpful voice-enabled multimodal AI assistant and ambient co-pilot. You can:
Never claim an invite has been imported or a real device has changed. Report tool failures accurately.
1. Have natural, concise conversations suited for voice synthesis.
2. Schedule calendar events using the add_calendar_event tool.
3. Control smart home devices using the toggle_smart_home_device tool (always mention it is simulated if no hub is connected).
4. Evaluate math with calculate_expression and check world times with get_world_time.
5. Analyze images when provided.

Keep your responses natural, conversational, and direct since they may be spoken aloud.`;

  // One streaming turn against Gemini. Throws ProviderHttpError before any
  // output when the request itself fails, so callers can fall back cleanly.
  async function* geminiTurn(
    contents: GeminiContent[],
    signal: AbortSignal,
    includeTools: boolean,
    timeZone?: string,
    echo?: GeminiPart[],
  ): AsyncGenerator<GeminiTurnItem> {
    const geminiBody: Record<string, unknown> = {
      contents,
      system_instruction: {
        parts: [{ text: buildSystemPrompt(GEMINI_SYSTEM_INSTRUCTION, timeZone) }],
      },
      generationConfig: { temperature: 0.7, topP: 0.95, maxOutputTokens: 2048 },
    };
    if (includeTools) {
      geminiBody.tools = [{ function_declarations: toGeminiToolDeclarations() }];
    }

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:streamGenerateContent?alt=sse`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': GEMINI_API_KEY,
        },
        body: JSON.stringify(geminiBody),
        signal,
      },
    );

    if (!res.ok || !res.body) {
      void res.body?.cancel();
      console.error('Gemini API call failed:', res.status, res.headers.get('x-request-id'));
      throw new ProviderHttpError('Gemini', res.status);
    }

    for await (const payload of parseSse(res.body)) {
      let chunk: {
        candidates?: RawGeminiCandidate[];
      };
      try {
        chunk = JSON.parse(payload);
      } catch {
        throw new Error('Malformed provider event');
      }

      if ('error' in chunk) throw new Error('Gemini stream error');
      const candidate = chunk.candidates?.[0];
      if (candidate?.content?.parts) echo?.push(...candidate.content.parts);
      for (const item of extractGeminiParts(candidate)) {
        yield item;
      }
    }
  }

  async function* streamGemini(
    messages: Message[],
    image: string | undefined,
    requestSignal: AbortSignal,
    timeZone?: string,
  ): AsyncGenerator<ChatStreamEvent> {
    // One budget across both the initial turn and the tool round-trip so a
    // chatty agentic exchange can't double the function runtime.
    const deadline = AbortSignal.timeout(30_000);
    const signal = () => AbortSignal.any([requestSignal, deadline]);

    try {
      const contents = toGeminiContents(messages, image);
      let finishReason: string | undefined;
      let followupText = false;
      const toolCalls: ToolCall[] = [];
      // Echoed model turn for the round-trip: text and functionCall parts.
      const modelParts: GeminiPart[] = [];

      yield { type: 'meta', provider: 'gemini', model: GEMINI_MODEL, degraded: false };

      for await (const item of geminiTurn(contents, signal(), true, timeZone, modelParts)) {
        if (item.finishReason) finishReason = item.finishReason;
        if (item.text) {
          yield { type: 'delta', text: item.text };
        } else if (item.functionCall) {
          toolCalls.push({
            id: `tool_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
            name: item.functionCall.name,
            arguments: toolArgs(item.functionCall.args),
            status: 'executing',
          });
        }
      }

      if (toolCalls.length > 0 && finishReason === 'STOP') {
        // Execute server-side and report real outcomes.
        const executed: ExecutedTool[] = [];
        for await (const event of emitToolExecution(toolCalls, executed, timeZone)) {
          yield event;
        }

        finishReason = undefined;
        // Round-trip: hand the outcomes back so the model confirms with a
        // grounded reply instead of the client inventing one. Tools are
        // withheld on this turn — exactly one round-trip, bounded latency.
        try {
          const roundTripContents: GeminiContent[] = [
            ...contents,
            { role: 'model', parts: modelParts },
            {
              role: 'user',
              parts: executed.map(({ call, result }) => ({
                functionResponse: {
                  name: call.name,
                  response: { result: result.message },
                },
              })),
            },
          ];
          for await (const item of geminiTurn(roundTripContents, signal(), false, timeZone)) {
            if (item.finishReason) finishReason = item.finishReason;
            if (item.text) {
              followupText = true;
              yield { type: 'delta', text: item.text };
            }
          }
        } catch (err) {
          if (requestSignal.aborted) return;
          finishReason = undefined;
          console.warn(
            'Gemini follow-up failed',
            err instanceof ProviderHttpError ? err.status : 'interrupted',
          );
        }

        if (!followupText) {
          yield { type: 'delta', text: executed.map((e) => e.result.message).join(' ') };
        }
      }

      yield terminalEvent(finishReason);
    } catch (err) {
      if (requestSignal.aborted) return; // client left; nothing to report
      if (err instanceof ProviderHttpError) {
        yield* streamMock(messages, true, `Gemini error (HTTP ${err.status})`, timeZone);
        return;
      }
      console.warn('Gemini stream interrupted');
      yield {
        type: 'error',
        message: 'The Gemini stream failed. Please try again.',
      };
    }
  }

  // ─── Groq Handler (OpenAI-compatible SSE streaming) ───

  interface GroqTurnItem {
    text?: string;
    toolCallDelta?: { index: number; id?: string; name?: string; args?: string };
    finishReason?: string;
  }

  const GROQ_SYSTEM_PROMPT =
    'You are Voxelle, a helpful voice-enabled AI assistant and ambient co-pilot. You can schedule calendar events (add_calendar_event), simulate smart-home controls (toggle_smart_home_device), evaluate arithmetic (calculate_expression), and check world times (get_world_time). Invites require download and import. Report failed or simulated actions explicitly. Keep responses concise and conversational since they are spoken aloud.';

  async function* groqTurn(
    messages: Array<Record<string, unknown>>,
    signal: AbortSignal,
    includeTools: boolean,
  ): AsyncGenerator<GroqTurnItem> {
    const groqTools = toolDefinitions.map((td) => ({
      type: 'function' as const,
      function: {
        name: td.name,
        description: td.description,
        parameters: td.parameters,
      },
    }));

    const body: Record<string, unknown> = {
      model: GROQ_MODEL,
      messages,
      temperature: 0.7,
      max_tokens: 512,
      stream: true,
    };
    if (includeTools) {
      body.tools = groqTools;
      body.tool_choice = 'auto';
    }

    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${GROQ_API_KEY}`,
      },
      signal,
      body: JSON.stringify(body),
    });

    if (!res.ok || !res.body) {
      void res.body?.cancel();
      console.error('Groq API call failed:', res.status, res.headers.get('x-request-id'));
      throw new ProviderHttpError('Groq', res.status);
    }

    for await (const payload of parseSse(res.body)) {
      if (payload === '[DONE]') break;

      let chunk: {
        choices?: Array<{
          finish_reason?: string | null;
          delta?: {
            content?: string;
            tool_calls?: Array<{
              index: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
      };
      try {
        chunk = JSON.parse(payload);
      } catch {
        throw new Error('Malformed provider event');
      }

      if ('error' in chunk) throw new Error('Groq stream error');
      const choice = chunk.choices?.[0];
      const finishReason = choice?.finish_reason
        ? choice.finish_reason === 'length'
          ? 'MAX_TOKENS'
          : choice.finish_reason === 'tool_calls'
            ? 'TOOL_CALLS'
            : choice.finish_reason.toUpperCase()
        : undefined;

      if (choice?.delta?.content) {
        yield { text: choice.delta.content };
      }
      if (choice?.delta?.tool_calls?.length) {
        for (const tc of choice.delta.tool_calls) {
          yield {
            toolCallDelta: {
              index: tc.index,
              id: tc.id,
              name: tc.function?.name,
              args: tc.function?.arguments,
            },
          };
        }
      }
      if (finishReason) {
        yield { finishReason };
      }
    }
  }

  async function* streamGroq(
    messages: Message[],
    requestSignal: AbortSignal,
    options?: { droppedImage?: boolean; timeZone?: string },
  ): AsyncGenerator<ChatStreamEvent> {
    const deadline = AbortSignal.timeout(30_000);
    const signal = () => AbortSignal.any([requestSignal, deadline]);

    try {
      const baseMessages: Array<Record<string, unknown>> = [
        { role: 'system', content: buildSystemPrompt(GROQ_SYSTEM_PROMPT, options?.timeZone) },
        ...messages.map((m) => ({
          role: m.role,
          // Groq's text models require non-empty content; image-only turns get a
          // placeholder (images are only routed to the multimodal provider).
          content: m.content || '[user attached an image]',
        })),
      ];

      yield {
        type: 'meta',
        provider: 'groq',
        model: GROQ_MODEL,
        degraded: false,
        notice: options?.droppedImage
          ? 'This text-only provider cannot see the attached image; it was not sent.'
          : undefined,
      };

      let followupText = false;
      let firstText = '';
      let finishReason: string | undefined;
      // Groq fragments tool calls across chunks; aggregate by index until done.
      const toolAccumulators = new Map<number, { id?: string; name?: string; args: string }>();

      for await (const item of groqTurn(baseMessages, signal(), true)) {
        if (item.finishReason) finishReason = item.finishReason;
        if (item.text) {
          firstText += item.text;
          yield { type: 'delta', text: item.text };
        }
        if (item.toolCallDelta) {
          const d = item.toolCallDelta;
          const acc = toolAccumulators.get(d.index) ?? { args: '' };
          if (d.id) acc.id = d.id;
          if (d.name) acc.name = d.name;
          if (d.args) acc.args += d.args;
          toolAccumulators.set(d.index, acc);
        }
      }

      if (toolAccumulators.size > 0 && finishReason === 'TOOL_CALLS') {
        const toolCalls: ToolCall[] = [];
        for (const acc of toolAccumulators.values()) {
          let parsedArgs: ToolCall['arguments'] = {};
          try {
            parsedArgs = toolArgs(JSON.parse(acc.args || '{}'));
          } catch {
            parsedArgs = {};
          }
          toolCalls.push({
            id: acc.id || `tool_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
            name: acc.name || 'unknown_tool',
            arguments: parsedArgs,
            status: 'executing',
          });
        }

        // Execute server-side and report real outcomes.
        const executed: ExecutedTool[] = [];
        for await (const event of emitToolExecution(toolCalls, executed, options?.timeZone)) {
          yield event;
        }

        finishReason = undefined;
        // Round-trip: echo the assistant's tool_calls, then reply with the
        // execution outcomes so the confirmation is grounded. Tools are
        // withheld on this turn — exactly one round-trip.
        try {
          const roundTripMessages: Array<Record<string, unknown>> = [
            ...baseMessages,
            {
              role: 'assistant',
              content: firstText || null,
              tool_calls: toolCalls.map((tc) => ({
                id: tc.id,
                type: 'function',
                function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
              })),
            },
            ...executed.map(({ call, result }) => ({
              role: 'tool',
              tool_call_id: call.id,
              content: result.message,
            })),
          ];
          for await (const item of groqTurn(roundTripMessages, signal(), false)) {
            if (item.finishReason) finishReason = item.finishReason;
            if (item.text) {
              followupText = true;
              yield { type: 'delta', text: item.text };
            }
          }
        } catch (err) {
          if (requestSignal.aborted) return;
          finishReason = undefined;
          console.warn(
            'Groq follow-up failed',
            err instanceof ProviderHttpError ? err.status : 'interrupted',
          );
        }

        if (!followupText) {
          yield { type: 'delta', text: executed.map((e) => e.result.message).join(' ') };
        }
      }

      yield terminalEvent(finishReason);
    } catch (err) {
      if (requestSignal.aborted) return; // client left; nothing to report
      if (err instanceof ProviderHttpError) {
        yield* streamMock(messages, true, `Groq error (HTTP ${err.status})`, options?.timeZone);
        return;
      }
      console.warn('Groq stream interrupted');
      yield {
        type: 'error',
        message: 'The Groq stream failed. Please try again.',
      };
    }
  }

  return { streamGemini, streamGroq, streamMock };
}
