const CLOCK = "local t = redis.call('TIME'); local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)";
const READ = CLOCK + `
local room = redis.call('HMGET', KEYS[1], 'revision', 'deadline', 'state')
if not room[1] then return {} end
return {room[1], room[2], now, room[3]}
`;
const WRITE = CLOCK + `
local revision = tonumber(redis.call('HGET', KEYS[1], 'revision') or '0')
local before = tonumber(ARGV[5])
if revision ~= tonumber(ARGV[1]) or (before > 0 and now >= before) then return {} end

local deadline = tonumber(ARGV[3])
local duration = tonumber(ARGV[4])
if duration > 0 then deadline = now + duration end
redis.call('HSET', KEYS[1], 'revision', revision + 1, 'deadline', deadline, 'state', ARGV[2])
local ttl = tonumber(ARGV[6])
if ttl > 0 then redis.call('EXPIRE', KEYS[1], ttl) end
return {revision + 1, deadline, now}
`;

const key = (room) => 'cscomposto:v1:room:' + room;

export function createRedisStore(command) {
  return {
    async read(room) {
      const [revision, deadline, now, state] = await command(['EVAL', READ, 1, key(room)]);
      return revision ? { revision: Number(revision), deadline: Number(deadline), now: Number(now), state: JSON.parse(state) } : null;
    },
    async write(room, revision, state, { deadline = 0, window = 0, before = 0, ttl = 0 } = {}) {
      const [next, expires, now] = await command([
        'EVAL', WRITE, 1, key(room), revision, JSON.stringify(state), deadline, window, before, ttl,
      ]);
      return next ? { revision: Number(next), deadline: Number(expires), now: Number(now) } : null;
    },
  };
}

export function createUpstashStore(env = process.env, send = fetch) {
  const credentials = [
    [env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN],
    [env.KV_REST_API_URL, env.KV_REST_API_TOKEN],
  ].find(([url, token]) => {
    if (typeof url !== 'string' || /\s/.test(url) || typeof token !== 'string' || !/^\S+$/.test(token)) return false;
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
    } catch {
      return false;
    }
  });
  if (!credentials) return null;
  const [url, token] = credentials;

  return createRedisStore(async (command) => {
    const response = await send(url, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(command),
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) throw new Error('Redis request failed');
    const { result, error } = await response.json();
    if (error || !Array.isArray(result)) throw new Error('Unexpected Redis response');
    return result;
  });
}
