import test from 'node:test';
import assert from 'node:assert/strict';
import { createProviders } from '../src/app/api/chat/providers.ts';

test(
  'opt-in Gemini text, image and calculator smoke',
  {
    skip: !process.env.GEMINI_API_KEY || process.env.VOXELLE_LIVE !== '1',
  },
  async () => {
    const image =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
    for (const [content, attachment] of [
      ['Say hello', undefined],
      ['Describe this pixel', image],
      ['Use calculate_expression to evaluate 123 * 45', undefined],
    ] as const) {
      const { streamGemini } = createProviders(process.env, fetch, Boolean(attachment));
      const events = await Array.fromAsync(
        streamGemini(
          [{ role: 'user', content, id: '1', timestamp: Date.now() }],
          attachment,
          AbortSignal.timeout(35000)
        )
      );
      assert.ok(events.every((e) => e.type !== 'meta' || (e.provider === 'gemini' && !e.degraded)));
      assert.ok(events.some((e) => e.type === 'delta' && e.text.trim()));
      const end = events.at(-1);
      assert.ok(end?.type === 'done' && end.finishReason === 'STOP');
      if (content.includes('calculate_expression')) {
        assert.ok(
          events.some((e) => e.type === 'tool_result' && e.ok && e.message.includes('5535'))
        );
      }
    }
  }
);
