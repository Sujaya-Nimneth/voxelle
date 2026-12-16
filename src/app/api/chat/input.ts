import { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_PROMPT } from '../../../lib/limits.ts';
import { validateTimeZone } from '../../../lib/providerHelpers.ts';
import { sanitizeMessages } from './messageSanitizer.ts';

const limit = 8 * 1024 * 1024;
const reject = (error: string, status = 400) => Response.json({ error }, { status });

export async function parseInput(request: Request) {
  const tooLarge = () => reject('Request exceeds 8 MiB.', 413);
  if (Number(request.headers.get('content-length')) > limit) return tooLarge();
  const reader = request.body?.getReader();
  if (!reader) return reject('Missing request body.');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let bytes = 0;
  let body;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        void reader.cancel().catch(() => {});
        return tooLarge();
      }
      text += decoder.decode(value, { stream: true });
    }
    body = JSON.parse(text + decoder.decode());
  } catch {
    return reject('Invalid JSON body.');
  } finally {
    reader.releaseLock();
  }
  if (!body || !Array.isArray(body.messages)) return reject('Expected a messages array.');
  const { messages, image } = body;
  const last = messages.at(-1);
  if (
    last?.role !== 'user' ||
    typeof last.content !== 'string' ||
    (!last.content.trim() && !image)
  ) {
    return reject('The final user turn must include text or an image.');
  }
  if (last.content.length > MAX_PROMPT) return reject('Message exceeds 4,000 characters.', 413);
  if (image !== undefined && image !== null) {
    const match =
      typeof image === 'string' && image.match(/^data:([^;]+);base64,([A-Za-z0-9+/]+={0,2})$/);
    if (!match || !IMAGE_TYPES.includes(match[1]) || match[2].length % 4) {
      return reject('Expected a PNG, JPEG, WebP or GIF image.');
    }
    if (Buffer.byteLength(match[2], 'base64') > MAX_IMAGE_BYTES)
      return reject('Image exceeds 4 MiB.', 413);
  }
  return {
    sanitizedMessages: sanitizeMessages(messages, Boolean(image)),
    validatedImage: image ?? undefined,
    timeZone: validateTimeZone(body.timeZone),
  };
}
