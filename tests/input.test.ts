import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInput } from '../src/app/api/chat/input.ts';
import { sharedQuota } from '../src/app/api/chat/quota.ts';

function parse(body: unknown) {
  return parseInput(
    new Request('https://example.test/chat', { method: 'POST', body: JSON.stringify(body) })
  );
}

test('reject malformed bodies and enforce byte and character limits without length header', async () => {
  for (const body of [
    null,
    {},
    { messages: [] },
    { messages: [{ role: 'assistant', content: 'wrong' }] },
    { messages: [{ role: 'user', content: '' }] },
    { messages: [{ role: 'user', content: 'a' }], image: 4 },
  ]) {
    const result = await parse(body);
    assert.ok(result instanceof Response && result.status === 400);
  }
  for (const content of ['x'.repeat(4001), 'é'.repeat(4 * 1024 * 1024)]) {
    const result = await parse({ messages: [{ role: 'user', content }] });
    assert.ok(result instanceof Response && result.status === 413);
  }
  const result = await parse({
    messages: [{ role: 'user', content: '' }],
    image: 'data:image/png;base64,YQ==',
  });
  assert.ok(!(result instanceof Response) && result.sanitizedMessages.length === 1);
});

test('public quota requires trusted identity, fails closed and handles exhausted budgets', async () => {
  const headers = new Headers();
  const env = {
    UPSTASH_REDIS_REST_URL: 'https://example.test',
    UPSTASH_REDIS_REST_TOKEN: 'test',
    VOXELLE_DAILY_REQUESTS: '10',
  };
  const denied = async () => Response.json({ result: 0 });
  assert.equal(await sharedQuota(headers, env, denied), 401);
  headers.set('x-voxelle-user', 'user');
  assert.equal(await sharedQuota(headers, {}, denied), 503);
  assert.equal(await sharedQuota(headers, env, denied), 429);
  assert.equal(await sharedQuota(headers, env, async () => Response.json({ result: 1 })), 200);
});
