'use client';

import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { optimizeImage } from '@/lib/imageUtils';
import { buildHistoryForApi } from '@/lib/chatResponse';
import { readChatStream, turnOutcome } from '@/lib/chatStream';
import { generateId } from '@/lib/ids';
import type { AssistantStatus, Message, ToolEvent } from '@/types/types';

export interface ChatPipelineDeps {
  addSessionEvent: (
    title: string,
    subtitle: string,
    eventStatus?: 'normal' | 'warn' | 'success'
  ) => void;
  speak: (text: string, onEnd?: () => void) => void;
  stopSpeaking: () => void;
  autoSpeak: boolean;
  ttsSupported: boolean;
}

/**
 * Owns the conversation pipeline: message state, streaming requests, tool
 * events, provider status, and the attached-image lifecycle. A single
 * generation token governs staleness — every new request and every reset
 * bumps it, and any late work from an older generation stands down.
 */
export function useChatPipeline({
  addSessionEvent,
  speak,
  stopSpeaking,
  autoSpeak,
  ttsSupported,
}: ChatPipelineDeps) {
  const [announcement, setAnnouncement] = useState('');
  const [status, setStatus] = useState<AssistantStatus>('idle');
  const [messages, setMessages] = useState<Message[]>([]);
  const [toolEvents, setToolEvents] = useState<ToolEvent[]>([]);
  const [uploadedImage, setUploadedImage] = useState<string | null>(null);
  const [activeProvider, setActiveProvider] = useState<string>('mock');
  const [activeModel, setActiveModel] = useState<string>('');
  const [isDegraded, setIsDegraded] = useState(false);
  const [degradedReason, setDegradedReason] = useState<string | null>(null);

  const autoSpeakRef = useRef(autoSpeak);
  useEffect(() => { autoSpeakRef.current = autoSpeak; }, [autoSpeak]);
  const abortControllerRef = useRef<AbortController | null>(null);
  const isNetworkBusyRef = useRef(false);
  const [retryBlocked, setRetryBlocked] = useState(false);
  const retryAfter = useRef(0);
  useEffect(() => {
    if (!retryBlocked) return;
    const timer = setTimeout(() => setRetryBlocked(false), retryAfter.current - Date.now());
    return () => clearTimeout(timer);
  }, [retryBlocked]);

  const requestGenerationRef = useRef(0);

  useEffect(() => () => {
    requestGenerationRef.current++;
    abortControllerRef.current?.abort();
  }, []);

  // Mirrors messages so processMessage can read the latest history without
  // depending on the messages state array (which would churn its identity on
  // every message and cascade through sendTextMessage into memoized children).
  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  // Handle image upload with auto-downscaling. A monotonic token guards the
  // async optimization: two rapid selections can't resolve out of order and
  // clobber the newer pick with a stale result.
  const imageOptimizeSeqRef = useRef(0);
  const handleSetUploadedImage = useCallback(async (image: string | null) => {
    if (!image) {
      imageOptimizeSeqRef.current++;
      setUploadedImage(null);
      return;
    }
    const seq = ++imageOptimizeSeqRef.current;
    const optimized = await optimizeImage(image);
    if (seq !== imageOptimizeSeqRef.current) return;
    setUploadedImage(optimized);
  }, []);

  // Helper to append a system error banner (dismissed on retry, never persisted)
  const appendSystemError = useCallback((content: string) => {
    setAnnouncement(content);
    setMessages((prev) => [
      ...prev.filter(m => m.role !== 'system'),
      { id: generateId(), role: 'system', content, timestamp: Date.now() },
    ]);
  }, []);

  // Process message pipeline with interruptibility and cancellation
  const processMessage = useCallback(
    async (userText: string, image?: string | null, options?: { isRetry?: boolean }) => {
      if (isNetworkBusyRef.current || Date.now() < retryAfter.current) return;
      const isRetry = options?.isRetry === true;

      // Abort any ongoing request before dispatching a new one
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }

      // Stop any speech immediately upon new input
      stopSpeaking();
      isNetworkBusyRef.current = true;

      const generation = ++requestGenerationRef.current;
      const controller = new AbortController();
      abortControllerRef.current = controller;
      let timedOut = false;
      // Deadline is idle-based: any stream progress (headers, deltas, tools)
      // re-arms it, so a slow but flowing stream isn't cut off at a flat 35s.
      let timeoutId: ReturnType<typeof setTimeout> | null = null;
      const armTimeout = () => {
        if (timeoutId) clearTimeout(timeoutId);
        timeoutId = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, 35000);
      };
      const disarmTimeout = () => {
        if (timeoutId) clearTimeout(timeoutId);
        timeoutId = null;
      };
      armTimeout();
      // Streaming assistant message id — created once the stream opens; the
      // catch path needs it to close out a partial shell on cancellation.
      let assistantMessageId: string | null = null;

      let fullText = '';
      const checkCurrent = () => {
        controller.signal.throwIfAborted();
        if (requestGenerationRef.current !== generation) throw new DOMException('Cancelled', 'AbortError');
      };
      let userMessage: Message;

      if (isRetry) {
        // Reuse the existing user turn (and its image) instead of appending a
        // duplicate. Everything after it — error banners and truncated
        // partial replies — is dropped so the outgoing history ends with the
        // user's question, not a half-finished assistant fragment.
        const msgs = messagesRef.current;
        const lastUserIdx = msgs.map((m) => m.role).lastIndexOf('user');
        if (lastUserIdx === -1) {
          disarmTimeout();
          isNetworkBusyRef.current = false;
          return;
        }
        userMessage = msgs[lastUserIdx];
        if (userMessage.hadImage && !userMessage.image) {
          userMessage = { ...userMessage, image: image || undefined };
          setUploadedImage(null);
        }
        setMessages((prev) => {
          const idx = prev.map((m) => m.id).lastIndexOf(userMessage.id);
          return idx === -1 ? prev : [...prev.slice(0, idx), userMessage];
        });
      } else {
        userMessage = {
          id: generateId(),
          role: 'user',
          content: userText,
          timestamp: Date.now(),
          image: image || undefined,
        };
        setMessages((prev) => [...prev.map(m => m.image ? { ...m, hadImage: true, image: undefined } : m), userMessage]);
      }

      // Transfer ownership at dispatch. A later selection belongs to the next turn.
      if (!isRetry && image) setUploadedImage(null);
      setAnnouncement('');
      setStatus('processing');

      const signalLabel = userMessage.content || 'Visual signal';
      addSessionEvent(
        `Signal dispatched: "${signalLabel.slice(0, 22)}${signalLabel.length > 22 ? '...' : ''}"`,
        'POST /api/chat',
        'normal'
      );

      try {
        // Prepare messages for API: strip system banners and old base64 images
        const historyForApi = buildHistoryForApi(
          messagesRef.current,
          isRetry ? undefined : userMessage
        );

        const requestStart = Date.now();
        let firstTokenAt: number | null = null;

        const timeZone =
          typeof Intl !== 'undefined'
            ? Intl.DateTimeFormat().resolvedOptions().timeZone
            : undefined;

        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: historyForApi,
            image: userMessage.image,
            timeZone,
          }),
          signal: controller.signal,
        });

        checkCurrent();
        if (!res.ok) {
          if (res.status === 429) {
            retryAfter.current = Date.now() + (Number(res.headers.get('Retry-After')) || 60) * 1000;
            setRetryBlocked(true);
          }
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error || `HTTP ${res.status}`);
        }
        if (!res.body) {
          disarmTimeout();
          throw new Error('The assistant returned an empty stream.');
        }

        // Streaming reply: a shell assistant message is appended once and its
        // content grows in place as deltas arrive (renders throttled).
        assistantMessageId = generateId();
        const shellId = assistantMessageId;
        setMessages((prev) => [
          ...prev,
          {
            id: shellId,
            role: 'assistant',
            content: '',
            timestamp: Date.now(),
            isStreaming: true,
          },
        ]);

        let lastRenderAt = 0;
        let receivedAnyEvent = false;
        let streamErrorMessage: string | null = null;
        const toolNameById = new Map<string, string>();

        const streamResult = await readChatStream(res.body, {
          onEvent: () => {
            checkCurrent();
            receivedAnyEvent = true;
            armTimeout(); // progress resets the idle deadline
          },
          onMeta: (meta) => {
            if (meta.provider) setActiveProvider(meta.provider);
            if (meta.model) setActiveModel(meta.model);
            if (meta.degraded !== undefined) {
              setIsDegraded(meta.degraded);
              setDegradedReason(meta.degraded ? meta.reason ?? null : null);
            }
            if (meta.notice) {
              setMessages(prev => prev.map(m => m.id === shellId ? { ...m, notice: meta.notice } : m));
              addSessionEvent('Provider notice', meta.notice, 'warn');
            }
          },
          onDelta: (text) => {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            fullText += text;
            const now = Date.now();
            if (now - lastRenderAt >= 60) {
              lastRenderAt = now;
              const snapshot = fullText;
              setMessages((prev) =>
                prev.map((m) => (m.id === shellId ? { ...m, content: snapshot } : m))
              );
            }
          },
          onTool: (tc) => {
            // The server announces a call as it begins executing it there;
            // the card completes when the tool_result event arrives.
            toolNameById.set(tc.id, tc.name);
            const toolEvent: ToolEvent = {
              id: generateId(),
              toolCall: tc,
              timestamp: Date.now(),
            };
            setToolEvents((prev) => [...prev, toolEvent]);
            addSessionEvent(
              `Tool executing: ${tc.name.replace(/_/g, ' ')}`,
              'Executed server-side',
              'warn'
            );
          },
          onToolResult: (result) => {
            const name = toolNameById.get(result.toolCallId) ?? 'tool';
            setToolEvents((prev) =>
              prev.map((te) =>
                te.toolCall.id === result.toolCallId
                  ? {
                      ...te,
                      toolCall: { ...te.toolCall, status: result.ok ? 'completed' : 'failed' },
                      result: result.message,
                      ics: result.ics,
                      simulated: result.simulated,
                    }
                  : te
              )
            );
            addSessionEvent(
              `Tool ${result.ok ? 'completed' : 'rejected'}: ${name.replace(/_/g, ' ')}`,
              result.message,
              result.ok ? 'success' : 'warn'
            );
          },
          onError: (message) => {
            streamErrorMessage = message;
          },
        });
        disarmTimeout();

        if (!receivedAnyEvent) {
          throw new Error('Received an invalid response from the assistant service.');
        }

        // A newer request or reset took over mid-stream
        if (requestGenerationRef.current !== generation) return;

        checkCurrent();
        const outcome = turnOutcome(streamResult, fullText);
        if (outcome === 'failed') throw new Error(streamErrorMessage || 'No reply received. Please retry.');
        const finalText = fullText;
        const wasTruncated = outcome !== 'complete';
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMessageId
              ? {
                  ...m,
                  content: finalText,
                  isStreaming: false,
                  truncated: wasTruncated || undefined,
                }
              : m
          )
        );

        setAnnouncement(wasTruncated ? 'Response interrupted' : 'Voxelle replied. ' + finalText.slice(0, 260));
        // Real throughput telemetry, not decoration.
        const ttft = firstTokenAt !== null ? firstTokenAt - requestStart : null;
        addSessionEvent(
          'Reply streamed',
          ttft !== null
            ? `${ttft} ms to first token · ${finalText.length} chars`
            : `${finalText.length} chars`,
          'normal'
        );

        if (wasTruncated) {
          const why = !streamResult.done
            ? 'Stream ended early'
            : `Finish reason: ${streamResult.finishReason}`;
          addSessionEvent('Response truncated', why, 'warn');
        }



        isNetworkBusyRef.current = false;

        // Voice playback if autoSpeak is enabled and TTS is supported
        if (autoSpeakRef.current && ttsSupported && finalText && !wasTruncated) {
          setStatus('idle');
          addSessionEvent('Voice response active', 'Browser speech synthesis', 'normal');
          speak(finalText, () => {
            addSessionEvent('Workspace nominal', 'Awaiting input', 'normal');
          });
        } else {
          setStatus('idle');
          addSessionEvent('Workspace nominal', 'Awaiting input', 'normal');
        }
      } catch (err: unknown) {
        disarmTimeout();

        if (requestGenerationRef.current !== generation) return;
        // Close out a partial streaming shell so a cancelled stream doesn't
        // leave a message stuck in streaming state (drop it if still empty).
        // Surviving partial text is marked truncated: it must render as
        // interrupted and never re-enter the outgoing history.
        if (assistantMessageId) {
          const shellId = assistantMessageId;
          setMessages((prev) =>
            prev
              .map((m) =>
                m.id === shellId && fullText.length > 0
                  ? { ...m, content: fullText, isStreaming: false, truncated: true }
                  : m
              )
              .filter((m) => m.id !== shellId || m.content.length > 0)
          );
        }


        isNetworkBusyRef.current = false;

        if (err instanceof Error && err.name === 'AbortError') {
          if (timedOut) {
            console.warn('Assistant stream stalled and timed out after 35s without progress.');
            appendSystemError('The assistant took too long to respond. Please try again.');
            setStatus('idle');
            addSessionEvent('Signal timed out', 'Retry available', 'warn');
          } else {
            if (fullText) setAnnouncement('Response interrupted');
            else appendSystemError('Generation cancelled.');
            setStatus('idle');
          }
          return;
        }

        console.error('Assistant pipeline error:', err);
        appendSystemError(
          err instanceof Error && err.message
            ? `Error: ${err.message}`
            : 'An error occurred while communicating with the assistant.'
        );
        setStatus('idle');
        addSessionEvent('Signal interrupted', 'Retry available', 'warn');
      } finally {
        disarmTimeout();
        if (generation === requestGenerationRef.current) {
          abortControllerRef.current = null;
          setToolEvents(prev => prev.map(event => event.toolCall.status === 'executing'
            ? { ...event, toolCall: { ...event.toolCall, status: 'failed' }, result: 'No result received.' }
            : event));
        }
      }
    },
    [ttsSupported, speak, stopSpeaking, addSessionEvent, appendSystemError]
  );

  // Retry the last user prompt if failed — reuses the existing turn rather
  // than dispatching (and duplicating) it again.
  const retryLastMessage = useCallback(() => {
    const lastUser = messagesRef.current.findLast(m => m.role === 'user');
    if (lastUser?.hadImage && !lastUser.image && !uploadedImage) {
      appendSystemError('Reattach the original image before retrying.');
      return;
    }
    processMessage('', uploadedImage, { isRetry: true });
  }, [processMessage, uploadedImage, appendSystemError]);

  const sendTextMessage = useCallback(
    (text: string): boolean => {
      const trimmed = text.trim();
      // Image-only sends are valid: the composer enables Send for an
      // attached image even without accompanying text.
      if (Date.now() < retryAfter.current || (!trimmed && !uploadedImage) || isNetworkBusyRef.current) return false;
      stopSpeaking();
      processMessage(trimmed, uploadedImage);
      return true;
    },
    [processMessage, uploadedImage, stopSpeaking]
  );

  // Interrupt an active generation stream while keeping any partial text
  // rendered so far (marked truncated in processMessage's catch path).
  const stopGenerating = useCallback(() => {
    if (!abortControllerRef.current && !isNetworkBusyRef.current) return;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    addSessionEvent('Generation stopped', 'Cancelled by user', 'normal');
  }, [addSessionEvent]);

  // Read an existing reply aloud directly — no LLM round-trip, nothing
  // appended to history.
  const speakMessage = useCallback(
    (text: string) => {
      if (isNetworkBusyRef.current || !text.trim()) return;
      stopSpeaking();
      setStatus('idle');
      addSessionEvent('Voice response active', 'Browser speech synthesis', 'normal');
      speak(text, () => {
        addSessionEvent('Workspace nominal', 'Awaiting input', 'normal');
      });
    },
    [speak, stopSpeaking, addSessionEvent]
  );

  // Core of "new conversation": invalidate any in-flight request (the
  // superseded request's catch path must not touch state after this) and
  // clear pipeline-owned state. Speech/localStorage concerns live above.
  const resetConversation = useCallback(() => {
    setAnnouncement('');
    requestGenerationRef.current++;
    imageOptimizeSeqRef.current++;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    isNetworkBusyRef.current = false;
    setUploadedImage(null);
    setMessages([]);
    setToolEvents([]);
    setStatus('idle');
  }, []);

  const dismissToolEvent = useCallback((id: string) => {
    setToolEvents((prev) => prev.filter((te) => te.id !== id));
  }, []);

  const isBusy = useCallback(() => isNetworkBusyRef.current, []);

  return useMemo(
    () => ({
      announcement,
      retryBlocked,
      status,

      messages,
      setMessages,
      toolEvents,
      dismissToolEvent,
      uploadedImage,
      setUploadedImage: handleSetUploadedImage,
      activeProvider,
      activeModel,
      isDegraded,
      degradedReason,
      processMessage,
      sendTextMessage,
      stopGenerating,
      retryLastMessage,
      speakMessage,
      resetConversation,
      isBusy,
    }),
    [
      announcement,
      retryBlocked,
      status,
      messages,
      toolEvents,
      dismissToolEvent,
      uploadedImage,
      handleSetUploadedImage,
      activeProvider,
      activeModel,
      isDegraded,
      degradedReason,
      processMessage,
      sendTextMessage,
      stopGenerating,
      retryLastMessage,
      speakMessage,
      resetConversation,
      isBusy,
    ]
  );
}
