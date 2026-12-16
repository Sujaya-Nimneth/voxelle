// The proxy must strip client-supplied identity headers and set its own.
// Atomically reserve both per-user and deployment-wide request capacity.
const reserve = `
local user = redis.call('INCR', KEYS[1])
if user == 1 then redis.call('EXPIRE', KEYS[1], 60) end
if user > 30 then return 0 end
local total = redis.call('INCR', KEYS[2])
if total == 1 then redis.call('EXPIRE', KEYS[2], 86400) end
if total > tonumber(ARGV[1]) then return 0 end
return 1`;

export async function sharedQuota(
  headers: Headers,
  env: Record<string, string | undefined>,
  transport: typeof fetch
) {
  const id = headers.get('x-voxelle-user');
  if (!id || id.length > 256) return 401;
  const { UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: token } = env;
  const daily = Number(env.VOXELLE_DAILY_REQUESTS);
  if (!url || !token || !Number.isSafeInteger(daily) || daily < 1) return 503;
  try {
    const response = await transport(url, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(['EVAL', reserve, 2, 'voxelle:user:' + id, 'voxelle:daily', daily]),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return 503;
    const { result } = await response.json();
    return result === 1 ? 200 : result === 0 ? 429 : 503;
  } catch {
    return 503;
  }
}
