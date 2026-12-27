import { createHash } from 'node:crypto';

export const ROUND_MS = 30_000;
export const MAX_WORD_LENGTH = 48;
export const ROUNDS = 5;
export const ROOM_TTL_SECONDS = 24 * 60 * 60;
export const WAITING_TTL_SECONDS = 30 * 60;
export const ROOM_ID = /^[a-f0-9]{36}$/;
const TOKEN = /^[a-f0-9]{64}$/;
const SEEDS = ['vento', 'janela', 'ponte', 'floresta', 'bússola'];

const hash = (value) => createHash('sha256').update(value).digest('hex');

export class GameError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export function normalizeWord(value) {
  if (typeof value !== 'string') throw new GameError(422, 'invalid_word');
  const word = value.normalize('NFC');
  if ([...word].length > MAX_WORD_LENGTH || /\p{M}{3,}/u.test(word)
      || !/^\p{L}/u.test(word) || /[^\p{L}\p{M}]/u.test(word)) {
    throw new GameError(422, 'invalid_word');
  }
  if (/^[cs]/i.test(word)) throw new GameError(422, 'blocked_initial');
  return word;
}

function newRound(number, base) {
  return {
    number,
    base,
    priority: (number - 1) % 2,
    words: [null, null],
    votes: [[false, false], [false, false]],
    points: null,
  };
}

function currentPhase(state, deadline, now) {
  if (state.phase === 'entry' && now >= deadline) {
    state.phase = 'reveal';
    // A timeout starts the reveal at the original cutoff, even if no one was polling.
    deadline += ROUND_MS;
  }
  if (state.phase === 'reveal' && now >= deadline) {
    const { number, base, words, votes } = state.round;
    const points = words.map((word, index) => Number(word !== null && !(votes[0][index] && votes[1][index])));
    state.round.points = points;
    state.scores = state.scores.map((score, index) => score + points[index]);
    const history = Array.isArray(state.history) ? state.history : (state.history = []);
    if (!history.some((entry) => entry.number === number)) {
      history.push({ number, base, words: [...words], points: [...points] });
    }
    state.phase = number === ROUNDS ? 'final' : 'result';
    deadline = 0;
  }
  return deadline;
}

function view(room, seat, state, { deadline, now }) {
  const { phase, round, scores } = state;
  return {
    room,
    seat,
    phase,
    serverNow: now,
    deadline: deadline || null,
    totalRounds: ROUNDS,
    scores,
    ...(phase === 'final' ? { history: Array.isArray(state.history) ? state.history : [] } : {}),
    round: round && {
      number: round.number,
      base: round.base,
      priority: round.priority,
      ...(phase === 'entry'
        ? { ownWord: round.words[seat] }
        : {
            words: round.words,
            ownVotes: round.votes[seat],
            points: round.points,
            refusals: round.points && round.words.map((word, index) =>
              word === null ? null : Number(round.votes[0][index]) + Number(round.votes[1][index])),
          }),
    },
  };
}

function play(state, seat, request, deadline) {
  const { round, phase } = state;
  if (request.action === 'state' || request.action === 'join' || request.action === 'create') return {};
  if (request.action === 'advance' && seat !== 0) throw new GameError(403, 'host_only');
  if (!round || request.round !== round.number) throw new GameError(409, 'stale_round');

  switch (request.action) {
    case 'submit': {
      if (phase !== 'entry') throw new GameError(409, 'entry_closed');
      const word = normalizeWord(request.word);
      if (round.words[seat] === word) return {};
      if (round.words[seat] !== null) throw new GameError(409, 'already_submitted');
      round.words[seat] = word;
      const bothSubmitted = round.words.every((answer) => answer !== null);
      if (bothSubmitted) state.phase = 'reveal';
      return { changed: true, before: deadline, window: bothSubmitted ? ROUND_MS : 0 };
    }
    case 'vote': {
      if (phase !== 'reveal') throw new GameError(409, 'voting_closed');
      const { target, refused } = request;
      if ((target !== 0 && target !== 1) || typeof refused !== 'boolean' || round.words[target] === null) {
        throw new GameError(422, 'invalid_vote');
      }
      if (round.votes[seat][target] === refused) return {};
      round.votes[seat][target] = refused;
      return { changed: true, before: deadline };
    }
    case 'advance': {
      if (phase !== 'result') throw new GameError(409, 'cannot_advance');
      const priority = round.priority;
      const base = (round.points[priority] && round.words[priority])
        || (round.points[1 - priority] && round.words[1 - priority])
        || SEEDS[round.number];
      state.round = newRound(round.number + 1, base);
      state.phase = 'entry';
      return { changed: true, window: ROUND_MS };
    }
  }
}

const ACTIONS = new Set(['create', 'join', 'state', 'submit', 'vote', 'advance']);

export async function handleGame(store, request) {
  if (!request || !ACTIONS.has(request.action) || typeof request.token !== 'string'
      || request.token.length !== 64 || !TOKEN.test(request.token)) {
    throw new GameError(400, 'invalid_request');
  }
  const { action, token } = request;
  const creating = action === 'create';
  const room = creating ? hash('invite:' + token).slice(0, 36) : request.room;
  if (typeof room !== 'string' || room.length !== 36 || !ROOM_ID.test(room)) throw new GameError(400, 'invalid_request');
  const identity = hash('seat:' + token);
  let snapshot = creating ? null : await store.read(room);

  for (let attempt = 0; attempt < 8; attempt++) {
    if (!snapshot) {
      if (!creating) throw new GameError(404, 'room_missing');
      const state = { seats: [identity, null], phase: 'waiting', round: null, scores: [0, 0], history: [] };
      const written = await store.write(room, 0, state, { ttl: WAITING_TTL_SECONDS });
      if (written) return view(room, 0, state, written);
    } else {
      const { state, revision, now } = snapshot;
      let seat = state.seats.indexOf(identity);
      if (seat === -1 && action === 'join') {
        if (state.seats[1]) throw new GameError(409, 'room_full');
        seat = 1;
        state.seats[seat] = identity;
        state.phase = 'entry';
        state.round = newRound(1, SEEDS[0]);
        const joined = await store.write(room, revision, state, { window: ROUND_MS, ttl: ROOM_TTL_SECONDS });
        if (joined) return view(room, seat, state, joined);
      } else {
        if (seat === -1) throw new GameError(403, 'seat_required');
        const deadline = currentPhase(state, snapshot.deadline, now);
        let change;
        let failure;
        try {
          change = play(state, seat, request, deadline);
        } catch (error) {
          if (!(error instanceof GameError)) throw error;
          failure = error;
          change = {};
        }
        if (!change.changed && deadline === snapshot.deadline) {
          if (failure) throw failure;
          return view(room, seat, state, snapshot);
        }
        const before = state.phase === 'reveal' ? deadline : 0;
        const written = await store.write(room, revision, state, { deadline, before, ...change });
        if (written) {
          if (failure) throw failure;
          return view(room, seat, state, written);
        }
      }
    }
    snapshot = await store.read(room);
  }
  throw new GameError(503, 'room_busy');
}
