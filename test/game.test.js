import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { gameEndpoint, versionEndpoint } from '../server/http.js';
import { MAX_WORD_LENGTH, ROUND_MS, ROOM_TTL_SECONDS, WAITING_TTL_SECONDS } from '../server/game.js';
import { createUpstashStore } from '../server/redis.js';
import { createMemoryStore } from '../scripts/memory-store.js';

const token = () => randomBytes(32).toString('hex');
const url = 'http://localhost/api/game';

function setup(wrapStore = (store) => store) {
  let now = 1_000_000;
  const tick = (amount) => { now += amount; };
  const endpoint = gameEndpoint(wrapStore(createMemoryStore(() => now), tick));
  let room;
  const host = token();
  const guest = token();

  async function call(action, credential, fields = {}) {
    const response = await endpoint(new Request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, room, token: credential, ...fields }),
    }));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return { status: response.status, ...await response.json() };
  }

  async function create() {
    const view = await call('create', host);
    assert.equal(view.status, 200);
    room = view.room;
    return view;
  }

  async function start() {
    await create();
    const joined = await call('join', guest);
    assert.equal(joined.status, 200);
    return joined;
  }

  const state = (credential = host) => call('state', credential);
  const submit = (credential, word, round = 1) => call('submit', credential, { word, round });
  const vote = (credential, target, refused = true, round = 1) => call('vote', credential, { target, refused, round });
  const advance = (round, credential = host) => call('advance', credential, { round });
  return { call, create, start, tick, host, guest, state, submit, vote, advance };
}

test('API keeps first submission and its existence private until the second valid word', async () => {
  const game = setup();
  const started = await game.start();
  assert.equal(started.round.base, (await game.state()).round.base);
  assert.equal(started.deadline - started.serverNow, ROUND_MS);
  const first = await game.submit(game.host, 'brisa');
  assert.equal(first.round.ownWord, 'brisa');
  assert.equal(first.phase, 'entry');
  const stillPrivate = await game.state(game.guest);
  assert.deepEqual(stillPrivate, started);
  assert.deepEqual(await game.call('state', token(), { seat: 0 }), { status: 403, error: 'seat_required' });

  game.tick(7300);
  assert.equal((await game.submit(game.guest, 'Sal')).error, 'blocked_initial');
  assert.equal((await game.state(game.guest)).phase, 'entry');
  const second = await game.submit(game.guest, 'rajada');
  assert.equal(second.phase, 'reveal');
  assert.equal(second.deadline - second.serverNow, ROUND_MS);
  assert.deepEqual(second.round.words, ['brisa', 'rajada']);
  assert.deepEqual((await game.state()).round.words, second.round.words);
  game.tick(ROUND_MS - 1);
  assert.equal((await game.state()).phase, 'reveal');
  game.tick(1);
  assert.equal((await game.state()).phase, 'result');
});

test('API validates Unicode and rejects invalid input without spending the seat submission', async () => {
  const game = setup();
  await game.start();
  for (const word of ['caju', 'Casa', 'sopro', 'Sombra']) {
    assert.deepEqual(await game.submit(game.host, word), { status: 422, error: 'blocked_initial' });
  }
  for (const word of ['', 123, null, ' duas', 'duas ', 'duas palavras', 'guarda-chuva', 'um2', '🌀', 'brisa\n', '\u0301a']) {
    assert.deepEqual(await game.submit(game.host, word), { status: 422, error: 'invalid_word' });
  }
  for (const word of ['a'.repeat(MAX_WORD_LENGTH + 1), 'a' + '\u0301'.repeat(5)]) {
    assert.deepEqual(await game.submit(game.host, word), { status: 422, error: 'invalid_word' });
  }
  const valid = await game.submit(game.host, 'a\u0301gua');
  assert.equal(valid.round.ownWord, 'água');
  assert.equal((await game.submit(game.host, 'água')).status, 200);
  assert.equal((await game.submit(game.host, 'brisa')).error, 'already_submitted');
  assert.deepEqual((await game.submit(game.guest, '風')).round.words, ['água', '風']);
});

test('API accepts a word at the maximum length after rejecting oversized input', async () => {
  const game = setup();
  await game.start();
  assert.deepEqual(await game.submit(game.host, 'a'.repeat(49)), { status: 422, error: 'invalid_word' });
  const word = 'a'.repeat(48);
  assert.equal((await game.submit(game.host, word)).round.ownWord, word);
});

test('a waiting room expires at its TTL even after an authenticated read', async () => {
  const game = setup();
  await game.create();
  game.tick(WAITING_TTL_SECONDS * 1000 - 1);
  assert.equal((await game.state()).status, 200);
  game.tick(1);
  assert.deepEqual(await game.call('join', game.guest), { status: 404, error: 'room_missing' });
});

test('joining promotes the TTL and reads and play do not renew it', async () => {
  const game = setup();
  await game.create();
  game.tick(WAITING_TTL_SECONDS * 1000 - 1);
  assert.equal((await game.call('join', game.guest)).status, 200);
  game.tick(1);
  assert.equal((await game.submit(game.host, 'brisa')).status, 200);
  game.tick(ROOM_TTL_SECONDS * 1000 - 2);
  assert.equal((await game.state()).status, 200);
  game.tick(1);
  assert.deepEqual(await game.state(game.guest), { status: 404, error: 'room_missing' });
});

test('entry and reveal keep original deadlines with late polling and no traffic', async () => {
  const game = setup();
  const started = await game.start();
  await game.submit(game.host, 'brisa');
  game.tick(ROUND_MS + 8000);
  assert.equal((await game.submit(game.guest, 'rajada')).error, 'entry_closed');
  const reveal = await game.state();
  assert.equal(reveal.phase, 'reveal');
  assert.equal(reveal.deadline, started.deadline + ROUND_MS);
  assert.deepEqual(reveal.round.words, ['brisa', null]);
  game.tick(ROUND_MS - 8000);
  assert.equal((await game.vote(game.host, 0)).error, 'voting_closed');
  const result = await game.state();
  assert.equal(result.phase, 'result');
  assert.deepEqual(result.round.points, [1, 0]);
  assert.deepEqual((await game.state()).scores, [1, 0]);

  await game.advance(1);
  game.tick(3 * ROUND_MS);
  assert.equal((await game.vote(game.guest, 0, true, 2)).error, 'voting_closed');
  const late = await game.state();
  assert.equal(late.phase, 'result');
  assert.equal(late.deadline, null);
  assert.deepEqual(late.round.points, [0, 0]);
  assert.deepEqual(late.scores, [1, 0]);
});

test('a mutation that crosses a deadline during atomic write cannot reopen the phase', async () => {
  let crossDeadline = false;
  const game = setup((store, tick) => ({
    ...store,
    write(room, revision, state, options) {
      if (crossDeadline) {
        crossDeadline = false;
        tick(1);
      }
      return store.write(room, revision, state, options);
    },
  }));
  await game.start();
  await game.submit(game.host, 'brisa');
  game.tick(ROUND_MS - 1);
  crossDeadline = true;
  assert.equal((await game.submit(game.guest, 'rajada')).error, 'entry_closed');
  const reveal = await game.state();
  assert.deepEqual(reveal.round.words, ['brisa', null]);
  game.tick(ROUND_MS - 1);
  crossDeadline = true;
  assert.equal((await game.vote(game.host, 0)).error, 'voting_closed');
  assert.deepEqual((await game.state()).round.refusals, [0, null]);
});

test('fixed seats survive retries, disconnects, and attempts to claim a full room', async () => {
  const game = setup();
  const [first, duplicate] = await Promise.all([game.create(), game.create()]);
  assert.equal(first.seat, 0);
  assert.equal(first.room, duplicate.room);
  const [one, two] = await Promise.all([game.call('join', game.guest), game.call('join', token())]);
  assert.deepEqual([one.status, two.status].sort(), [200, 409]);
  const joined = [one, two].find((view) => view.status === 200);
  assert.equal(joined.seat, 1);
  assert.equal((await game.call('join', token())).error, 'room_full');
  game.tick(3 * ROUND_MS);
  assert.equal((await game.state()).phase, 'result');
  assert.equal((await game.call('join', token())).error, 'room_full');
  assert.equal((await game.call('join', game.host)).seat, 0);
  if (one.status === 200) assert.equal((await game.state(game.guest)).seat, 1);
  game.tick(ROOM_TTL_SECONDS * 1000);
  assert.equal((await game.state()).error, 'room_missing');
});

test('refusals, alternating priority, hosted advances, and five-round tied final', async () => {
  const game = setup();
  const first = await game.start();
  assert.equal(first.round.priority, 0);
  assert.equal((await game.advance(1, game.guest)).error, 'host_only');

  await game.submit(game.host, 'brisa');
  await game.submit(game.guest, 'rajada');
  await game.vote(game.host, 0);
  const undo = await game.vote(game.host, 0, false);
  assert.deepEqual(undo.round.ownVotes, [false, false]);
  assert.deepEqual((await game.state(game.guest)).round.ownVotes, [false, false]);
  await game.vote(game.guest, 1);
  game.tick(ROUND_MS);
  const result = await game.state();
  assert.deepEqual(result.round.refusals, [0, 1]);
  assert.deepEqual(result.round.points, [1, 1]);
  const second = await game.advance(1);
  assert.equal(second.round.base, 'brisa');
  assert.equal(second.round.priority, 1);
  assert.equal((await game.submit(game.host, 'folha', 1)).error, 'stale_round');

  await game.submit(game.guest, 'ar', 2);
  game.tick(ROUND_MS);
  assert.equal((await game.vote(game.guest, 0, true, 2)).error, 'invalid_vote');
  await game.vote(game.guest, 1, true, 2);
  game.tick(ROUND_MS);
  const absent = await game.state();
  assert.deepEqual(absent.round.refusals, [null, 1]);
  assert.deepEqual(absent.round.points, [0, 1]);
  const third = await game.advance(2);
  assert.equal(third.round.base, 'ar');
  assert.equal(third.round.priority, 0);

  await game.submit(game.host, 'folha', 3);
  await game.submit(game.guest, 'nuvem', 3);
  await Promise.all([game.vote(game.host, 1, true, 3), game.vote(game.guest, 1, true, 3)]);
  game.tick(ROUND_MS);
  const rejected = await game.state();
  assert.deepEqual(rejected.round.refusals, [0, 2]);
  assert.deepEqual(rejected.round.points, [1, 0]);
  const fourth = await game.advance(3);
  assert.equal(fourth.round.priority, 1);
  assert.equal(fourth.round.base, 'folha');

  game.tick(2 * ROUND_MS);
  const fifth = await game.advance(4);
  assert.equal(fifth.round.base, 'bússola');
  assert.equal(fifth.round.priority, 0);
  game.tick(2 * ROUND_MS);
  const final = await game.state();
  assert.equal(final.phase, 'final');
  assert.deepEqual(final.scores, [2, 2]);
  assert.equal((await game.advance(5)).error, 'cannot_advance');
});

test('final response exposes five ordered history rounds and omits history earlier', async () => {
  const game = setup();
  const waiting = await game.create();
  assert.equal('history' in waiting, false);
  const entry = await game.call('join', game.guest);
  assert.equal('history' in entry, false);

  const plays = [
    ['brisa', 'rajada'],
    ['folha', 'nuvem'],
    ['barco', 'areia'],
    ['farol', 'onda'],
    ['pedra', 'rio'],
  ];
  for (let index = 0; index < plays.length; index++) {
    const round = index + 1;
    const [hostWord, guestWord] = plays[index];
    if (round > 1) {
      const next = await game.advance(index);
      assert.equal(next.phase, 'entry');
      assert.equal('history' in next, false);
    }
    assert.equal((await game.submit(game.host, hostWord, round)).phase, 'entry');
    const reveal = await game.submit(game.guest, guestWord, round);
    assert.equal(reveal.phase, 'reveal');
    assert.equal('history' in reveal, false);
    game.tick(ROUND_MS);
    const result = await game.state();
    if (round < 5) {
      assert.equal(result.phase, 'result');
      assert.equal('history' in result, false);
    } else {
      assert.equal(result.phase, 'final');
      assert.deepEqual(result.history, [
        { number: 1, base: 'vento', words: ['brisa', 'rajada'], points: [1, 1] },
        { number: 2, base: 'brisa', words: ['folha', 'nuvem'], points: [1, 1] },
        { number: 3, base: 'nuvem', words: ['barco', 'areia'], points: [1, 1] },
        { number: 4, base: 'barco', words: ['farol', 'onda'], points: [1, 1] },
        { number: 5, base: 'onda', words: ['pedra', 'rio'], points: [1, 1] },
      ]);
      const repeated = await game.state(game.guest);
      assert.deepEqual(repeated.history, result.history);
    }
  }
});

test('final response falls back to empty history for legacy rooms without stored history', async () => {
  const game = setup((store) => ({
    ...store,
    async read(room) {
      const snapshot = await store.read(room);
      if (snapshot?.state?.phase === 'final') delete snapshot.state.history;
      return snapshot;
    },
  }));
  await game.start();
  for (let round = 1; round <= 5; round++) {
    if (round > 1) await game.advance(round - 1);
    await game.submit(game.host, 'brisa', round);
    await game.submit(game.guest, 'rajada', round);
    game.tick(ROUND_MS);
    await game.state();
  }
  const legacy = await game.state();
  assert.equal(legacy.phase, 'final');
  assert.deepEqual(legacy.history, []);
});

test('tries both concurrent submissions and same-round advances exactly once', async () => {
  const game = setup();
  await game.start();
  const submitted = await Promise.all([
    game.submit(game.host, 'folha'),
    game.submit(game.guest, 'nuvem'),
  ]);
  assert.deepEqual(submitted.map((view) => view.phase).sort(), ['entry', 'reveal']);
  assert.deepEqual((await game.state()).round.words, ['folha', 'nuvem']);
  game.tick(ROUND_MS);
  const advanced = await Promise.all([game.advance(1), game.advance(1)]);
  assert.deepEqual(advanced.map((view) => view.status).sort(), [200, 409]);
  assert.equal((await game.state()).round.number, 2);
  assert.deepEqual((await game.state()).scores, [1, 1]);
});

test('follows the other accepted response when the priority response is rejected', async () => {
  const game = setup();
  await game.start();
  await game.submit(game.host, 'brisa');
  await game.submit(game.guest, 'rajada');
  await game.vote(game.host, 0);
  await game.vote(game.guest, 0);
  game.tick(ROUND_MS);
  const next = await game.advance(1);
  assert.equal(next.round.base, 'rajada');

  await game.submit(game.host, 'folha', 2);
  await game.submit(game.guest, 'nuvem', 2);
  game.tick(ROUND_MS);
  const third = await game.advance(2);
  assert.equal(third.round.base, 'nuvem');
});

test('deployment fails explicitly without storage and exposes only a configured SHA', async () => {
  assert.equal(createUpstashStore({}), null);
  const endpoint = gameEndpoint(null);
  const response = await endpoint(new Request(url, { method: 'POST' }));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'storage_unconfigured' });

  const request = new Request('http://localhost/api/version');
  const empty = versionEndpoint(request, {});
  assert.equal(empty.status, 503);
  const sha = 'ab'.repeat(20);
  const configured = versionEndpoint(request, {
    VERCEL_GIT_COMMIT_SHA: sha,
    UPSTASH_REDIS_REST_TOKEN: 'private',
  });
  assert.equal(configured.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await configured.json(), { sha });
  assert.deepEqual(await versionEndpoint(request, { CSCOMPOSTO_DEPLOY_SHA: sha }).json(), { sha });
});

test('Upstash adapter rejects invalid credentials and falls back to a valid pair', () => {
  const invalidPairs = [
    ['http://example.invalid', 'token'],
    ['not a url', 'token'],
    ['https://example.invalid/path with space', 'token'],
    ['https://user:password@example.invalid', 'token'],
    ['https://example.invalid', 'invalid token'],
    ['https://example.invalid', 'invalid\ntoken'],
    ['https://example.invalid', 123],
  ];
  for (const [url, token] of invalidPairs) {
    assert.equal(createUpstashStore({ UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: token }), null);
    assert.ok(createUpstashStore({
      UPSTASH_REDIS_REST_URL: url,
      UPSTASH_REDIS_REST_TOKEN: token,
      KV_REST_API_URL: 'https://example.invalid',
      KV_REST_API_TOKEN: 'valid-token',
    }));
  }
});

test('Upstash adapter sends JSON commands to the configured server and never echoes provider errors', async () => {
  const store = createUpstashStore({
    UPSTASH_REDIS_REST_URL: 'https://partial.invalid',
    KV_REST_API_URL: 'https://example.invalid',
    KV_REST_API_TOKEN: 'mock-value',
  }, async (target, request) => {
    assert.equal(target, 'https://example.invalid');
    assert.equal(request.headers.Authorization, 'Bearer mock-value');
    assert.equal(request.redirect, 'error');
    const [command, , count, key] = JSON.parse(request.body);
    assert.equal(command, 'EVAL');
    assert.equal(count, 1);
    assert.match(key, /^cscomposto:v1:room:[a-f0-9]{36}$/);
    return Response.json({ error: 'provider internals' });
  });
  const endpoint = gameEndpoint(store);
  const response = await endpoint(new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'create', token: token() }),
  }));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'storage_unavailable' });
});
