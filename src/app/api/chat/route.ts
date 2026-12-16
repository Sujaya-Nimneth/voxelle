import { validateTimeZone } from '@/lib/providerHelpers';
import { NextRequest, NextResponse } from 'next/server';
import { sanitizeMessages } from './messageSanitizer';
import { createProviders } from './providers';
import type { Message, ChatStreamEvent } from '@/types/types';

// ─── Configuration ───
const AI_PROVIDER = (process.env.AI_PROVIDER || 'mock').toLowerCase();
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GROQ_API_KEY = process.env.GROQ_API_KEY || '';

// ─── Rate Limiter (Token bucket per client IP, bounded FIFO) ───
const rateLimitMap = new Map<string, { count: number; resetTime: number }>();
const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
const MAX_REQUESTS_PER_WINDOW = 30; // 30 requests per minute
const MAX_RATE_LIMIT_ENTRIES = 2000;

// One-shot warnings: logging on every request just floods serverless logs.
const warnedOnce = new Set<string>();
function warnOnce(key: string, message: string) {
  if (warnedOnce.has(key)) return;
  warnedOnce.add(key);
  console.warn(message);
}

// ─── Input Validation ───
const ALLOWED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);
const MAX_IMAGE_BASE64_LENGTH = 7 * 1024 * 1024; // ~5MB file size
const MAX_JSON_CONTENT_LENGTH = 8 * 1024 * 1024; // 8MB request cap before buffering JSON

export async function POST(request: NextRequest) {
  try {
    // 1. Rate Limiting Check
    const clientIp =
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      request.headers.get('x-real-ip') ||
      'anonymous-client';

    if (!checkRateLimit(clientIp)) {
      return NextResponse.json(
        { error: 'Rate limit exceeded. Please wait a minute before sending more signals.' },
        { status: 429, headers: { 'Retry-After': '60' } }
      );
    }

    // 2. Payload Size Check & Body Parsing
    const contentLengthHeader = request.headers.get('content-length');
    if (contentLengthHeader !== null) {
      const contentLength = Number(contentLengthHeader);
      if (Number.isFinite(contentLength) && contentLength > MAX_JSON_CONTENT_LENGTH) {
        return NextResponse.json(
          { error: 'Request payload exceeds maximum allowed size (8MB limit)' },
          { status: 413 }
        );
      }
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    const { messages, image, timeZone: rawTimeZone } = body;
    const timeZone = validateTimeZone(rawTimeZone);

    if (!Array.isArray(messages) || messages.length === 0) {
      return NextResponse.json(
        { error: 'Invalid payload: messages must be a non-empty array' },
        { status: 400 }
      );
    }

    // Sanitize and filter messages: retain only user and assistant messages,
    // capped at the window; an empty-content final user turn survives when an
    // image is attached (image-only send).
    const sanitizedMessages: Message[] = sanitizeMessages(
      messages,
      typeof image === 'string' && image.length > 0
    );

    if (sanitizedMessages.length === 0) {
      return NextResponse.json(
        { error: 'No valid user or assistant messages provided' },
        { status: 400 }
      );
    }

    // Validate optional image data URI
    let validatedImage: string | undefined = undefined;
    if (typeof image === 'string' && image.length > 0) {
      if (image.length > MAX_IMAGE_BASE64_LENGTH) {
        return NextResponse.json(
          { error: 'Image payload exceeds maximum allowed size (5MB limit)' },
          { status: 413 }
        );
      }

      const match = image.match(/^data:([^;]+);base64,([A-Za-z0-9+/=]+)$/);
      if (!match || !ALLOWED_MIME_TYPES.has(match[1].toLowerCase())) {
        return NextResponse.json(
          { error: 'Invalid image format. Allowed formats: PNG, JPEG, WebP, GIF' },
          { status: 400 }
        );
      }
      validatedImage = image;
    }

    // 3. Dispatch to provider — every path streams NDJSON events. The request
    // signal is threaded through so a client disconnect also cancels the
    // upstream provider call instead of streaming it into the void.
    const { streamGemini, streamGroq, streamMock } = createProviders(process.env, fetch, !!validatedImage);
    switch (AI_PROVIDER) {
      case 'gemini':
        if (!GEMINI_API_KEY) {
          warnOnce('gemini-key', 'GEMINI_API_KEY is not configured. Falling back to mock engine.');
          return streamNdjson(
            streamMock(sanitizedMessages, true, 'Gemini API key not configured', timeZone),
            request.signal
          );
        }
        return streamNdjson(
          streamGemini(sanitizedMessages, validatedImage, request.signal, timeZone),
          request.signal
        );

      case 'groq': {
        if (!GROQ_API_KEY) {
          warnOnce('groq-key', 'GROQ_API_KEY is not configured. Falling back to mock engine.');
          return streamNdjson(
            streamMock(sanitizedMessages, true, 'Groq API key not configured', timeZone),
            request.signal
          );
        }
        return streamNdjson(
          streamGroq(sanitizedMessages, request.signal, {
            droppedImage: validatedImage !== undefined,
            timeZone,
          }),
          request.signal
        );
      }

      case 'mock':
      default:
        return streamNdjson(streamMock(sanitizedMessages, false, undefined, timeZone), request.signal);
    }
  } catch (error) {
    console.error('Chat API unexpected error:', error);
    return NextResponse.json(
      { error: 'Internal server error processing assistant request' },
      { status: 500 }
    );
  }
}

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const client = rateLimitMap.get(ip);

  if (!client || now > client.resetTime) {
    if (client) {
      rateLimitMap.delete(ip);
    }
    if (rateLimitMap.size >= MAX_RATE_LIMIT_ENTRIES) {
      for (const [key, record] of rateLimitMap.entries()) {
        if (now > record.resetTime) {
          rateLimitMap.delete(key);
        }
      }
      while (rateLimitMap.size >= MAX_RATE_LIMIT_ENTRIES) {
        const oldestKey = rateLimitMap.keys().next().value;
        if (oldestKey === undefined) break;
        rateLimitMap.delete(oldestKey);
      }
    }
    rateLimitMap.set(ip, { count: 1, resetTime: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }

  if (client.count >= MAX_REQUESTS_PER_WINDOW) {
    return false;
  }

  client.count += 1;
  return true;
}

// ─── NDJSON stream plumbing ───

function streamNdjson(events: AsyncGenerator<ChatStreamEvent>, requestSignal?: AbortSignal): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const event of events) {
          controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
        }
      } catch (err) {
        if (!requestSignal?.aborted) {
          console.error('Chat stream crashed:', err);
        }
        try {
          controller.enqueue(
            encoder.encode(
              JSON.stringify({ type: 'error', message: 'The assistant stream failed.' }) + '\n'
            )
          );
        } catch {
          // Client already disconnected
        }
      } finally {
        try {
          controller.close();
        } catch {
          // Already closed
        }
      }
    },
    // Client disconnected — stop pulling from the provider upstream. The
    // generator is queued a return, which runs its cleanup once the current
    // await settles (the aborted fetch makes that immediate).
    cancel() {
      void events.return(undefined);
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no', // don't let proxies buffer the stream
    },
  });
}

