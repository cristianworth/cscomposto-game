import { ROOM_TTL_SECONDS } from '../server/game.js';

export function createMemoryStore(clock = Date.now) {
  const rooms = new Map();

  function find(room, now) {
    const snapshot = rooms.get(room);
    if (snapshot && now < snapshot.expiresAt) return snapshot;
    rooms.delete(room);
    return null;
  }

  return {
    async read(room) {
      const now = clock();
      const snapshot = find(room, now);
      return snapshot && { ...structuredClone(snapshot), now };
    },
    async write(room, revision, state, { deadline = 0, window = 0, before = 0 } = {}) {
      const now = clock();
      const existing = find(room, now);
      if ((existing?.revision ?? 0) !== revision || (before && now >= before)) return null;
      const written = { revision: revision + 1, deadline: window ? now + window : deadline, now };
      rooms.set(room, {
        ...written,
        state: structuredClone(state),
        expiresAt: existing?.expiresAt ?? now + ROOM_TTL_SECONDS * 1000,
      });
      return written;
    },
  };
}
