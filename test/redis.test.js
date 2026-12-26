import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ROUND_MS, ROOM_TTL_SECONDS, WAITING_TTL_SECONDS, handleGame } from '../server/game.js';
import { createUpstashStore } from '../server/redis.js';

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
