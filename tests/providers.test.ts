import test from 'node:test';
import assert from 'node:assert/strict';
import { createProviders } from '../src/app/api/chat/providers.ts';

const messages = [{ role: 'user' as const, id: '1', timestamp: 1, content: 'Calculate 10 / 0' }];
const signal = new AbortController().signal;
const signed = {
  thoughtSignature: 'signature',
  functionCall: { name: 'calculate_expression', args: { expression: '10 / 0' } },
};
function sse(data: unknown) {
  const bytes = new TextEncoder().encode('data: ' + JSON.stringify(data));
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, 9));
        controller.enqueue(bytes.slice(9));
        controller.close();
      },
    }),
  );
}

for (const provider of ['gemini', 'groq']) {
  function reply(reason?: string) {
    return sse(
      provider === 'gemini'
        ? { candidates: [{ content: { parts: [{ text: 'hello' }] }, finishReason: reason }] }
        : { choices: [{ delta: { content: 'hello' }, finish_reason: reason?.toLowerCase() }] },
    );
  }
  function run(transport: typeof fetch) {
    const handlers = createProviders({}, transport);
    return Array.fromAsync(
      provider === 'gemini'
        ? handlers.streamGemini(messages, 'data:image/png;base64,YQ==', signal)
        : handlers.streamGroq(messages, signal),
    );
  }
  test(provider + ' distinguishes terminal events, cutoff and early EOF', async () => {
    for (const reason of ['STOP', undefined, 'MAX_TOKENS']) {
      const events = await run(async () => reply(reason));
      assert.deepEqual(events[1], { type: 'delta', text: 'hello' });
      const end = events.at(-1);
      assert.equal(end?.type, reason ? 'done' : 'error');
      if (end?.type === 'done') assert.equal(end.finishReason, reason);
    }
  });
  test(provider + ' preserves real executor failure on lost follow-up', async () => {
    let calls = 0;
    let echo: unknown;
    const events = await run(async (_, init) => {
      const body = JSON.parse(String(init?.body));
      if (++calls === 1) {
        if (provider === 'gemini') assert.equal(body.contents[0].parts[1].inline_data.data, 'YQ==');
        return sse(
          provider === 'gemini'
            ? { candidates: [{ content: { parts: [signed] }, finishReason: 'STOP' }] }
            : {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: 'a',
                          function: {
                            name: signed.functionCall.name,
                            arguments: JSON.stringify(signed.functionCall.args),
                          },
                        },
                      ],
                    },
                    finish_reason: 'tool_calls',
                  },
                ],
              },
        );
      }
      if (provider === 'gemini') echo = body.contents[1].parts;
      return new Response(null, { status: 503 });
    });
    assert.equal(calls, 2);
    if (provider === 'gemini') assert.deepEqual(echo, [signed]);
    assert.equal(events.at(-1)?.type, 'error');
    assert.match(JSON.stringify(events), /Could not evaluate/);
    assert.doesNotMatch(JSON.stringify(events), /signature|I've calculated/);
  });
  test(provider + ' stream errors and timeouts have no successful terminal event', async () => {
    for (const transport of [
      async () => sse({error:{message:'internal provider detail'}}),
      async () => { throw new DOMException('Deadline exceeded', 'TimeoutError'); },
      async () => new Response(new ReadableStream({
        start(controller) { controller.error(new Error('Read failed')); },
      })),
    ]) {
      const events = await run(transport);
      assert.equal(events.at(-1)?.type, 'error');
      assert.equal(events.some(e => e.type === 'done'), false);
      assert.doesNotMatch(JSON.stringify(events), /internal provider detail/);
    }
  });
  test(provider + ' labels unavailable models as degraded', async () => {
    const events = await run(async () => new Response(null, { status: 404 }));
    assert.ok(events.some((e) => e.type === 'meta' && e.degraded && e.provider === 'mock'));
  });
}
