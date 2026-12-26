import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ROUND_MS, ROOM_TTL_SECONDS, WAITING_TTL_SECONDS, handleGame } from '../server/game.js';
import { createRedisStore, createUpstashStore } from '../server/redis.js';

test('Redis store passes read and write arguments and parses results', async () => {
  const calls = [];
  const results = [['2', '100', '50', '{"phase":"entry"}'], ['3', '200', '60']];
  const store = createRedisStore(async (args) => {
    calls.push(args);
    return results.shift();
  });
  const state = { phase: 'entry' };
  assert.deepEqual(await store.read('ABC'), { revision: 2, deadline: 100, now: 50, state });
  assert.deepEqual(await store.write('ABC', 2, state, { deadline: 100, window: 200, before: 300, ttl: ROOM_TTL_SECONDS }),
    { revision: 3, deadline: 200, now: 60 });
  assert.equal(typeof calls[0][1], 'string');
  assert.match(calls[0][1], /HMGET/);
  assert.deepEqual([calls[0][0], ...calls[0].slice(2)], ['EVAL', 1, 'cscomposto:v1:room:ABC']);
  assert.equal(typeof calls[1][1], 'string');
  assert.match(calls[1][1], /HSET/);
  assert.deepEqual([calls[1][0], ...calls[1].slice(2)],
    ['EVAL', 1, 'cscomposto:v1:room:ABC', 2, JSON.stringify(state), 100, 200, 300, ROOM_TTL_SECONDS]);
});

test('Redis store returns null for empty read and write results', async () => {
  const store = createRedisStore(async () => []);
  assert.equal(await store.read('ABC'), null);
  assert.equal(await store.write('ABC', 0, {}), null);
});

test('Upstash store rejects HTTP errors and non-array results', async () => {
  const env = { UPSTASH_REDIS_REST_URL: 'https://example.invalid', UPSTASH_REDIS_REST_TOKEN: 'test' };
  const httpError = createUpstashStore(env, async () => new Response(null, { status: 500 }));
  await assert.rejects(httpError.read('ABC'), /Redis request failed/);
  const invalidResult = createUpstashStore(env, async () => Response.json({ result: {} }));
  await assert.rejects(invalidResult.read('ABC'), /Unexpected Redis response/);
});

const redisPort = process.env.REDIS_TEST_PORT;

test('real Redis serializes separate API instances, keeps TTL and enforces the server clock', {
  skip: !redisPort && 'Set REDIS_TEST_PORT for a disposable loopback Redis',
}, async () => {
  const cli = process.env.REDIS_CLI || 'redis-cli';
  const run = promisify(execFile);
  async function command(args) {
    const { stdout } = await run(cli, ['--json', '-h', '127.0.0.1', '-p', redisPort, ...args.map(String)], {
      timeout: 5000,
    });
    return JSON.parse(stdout);
  }
  const env = { UPSTASH_REDIS_REST_URL: 'https://example.invalid', UPSTASH_REDIS_REST_TOKEN: 'test' };
  const send = async (_, request) => Response.json({ result: await command(JSON.parse(request.body)) });
  const createClient = () => createUpstashStore(env, send);
  const hostStore = createClient();
  const guestStore = createClient();
  const token = () => randomBytes(32).toString('hex');
  const host = token();
  const guest = token();
  const create = await handleGame(hostStore, { action: 'create', token: host });
  const { room } = create;
  const key = 'cscomposto:v1:room:' + room;
  const call = (store, credential, action, fields) =>
    handleGame(store, { room, token: credential, action, round: 1, ...fields });

  try {
    const waitingTTL = await command(['PTTL', key]);
    assert.ok(waitingTTL > (WAITING_TTL_SECONDS - 10) * 1000 && waitingTTL <= WAITING_TTL_SECONDS * 1000);
    const joined = await call(guestStore, guest, 'join');
    assert.equal(joined.deadline - joined.serverNow, ROUND_MS);
    const originalTTL = await command(['PTTL', key]);
    assert.ok(originalTTL > (ROOM_TTL_SECONDS - 10) * 1000 && originalTTL <= ROOM_TTL_SECONDS * 1000);

    const [one, two] = await Promise.all([
      call(hostStore, host, 'submit', { word: 'água' }),
      call(guestStore, guest, 'submit', { word: 'vento' }),
    ]);
    assert.deepEqual([one.phase, two.phase].sort(), ['entry', 'reveal']);
    const reveal = await call(hostStore, host, 'state');
    assert.deepEqual(reveal.round.words, ['água', 'vento']);
    await Promise.all([
      call(hostStore, host, 'vote', { target: 0, refused: true }),
      call(guestStore, guest, 'vote', { target: 0, refused: true }),
    ]);

    await command(['HSET', key, 'deadline', '1']);
    const result = await call(guestStore, guest, 'state');
    assert.deepEqual(result.round.points, [0, 1]);
    assert.equal(result.phase, 'result');
    const ttlAfterPlay = await command(['PTTL', key]);
    assert.ok(ttlAfterPlay > 0 && ttlAfterPlay < originalTTL);
  } finally {
    await command(['DEL', key]);
  }
});
