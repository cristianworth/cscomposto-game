import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ROLES,
  PHASES,
  MESSAGES,
  isValidRoom,
  resolveBootTarget,
  isNewerView,
  isStaleView,
  formatWinner,
  formatVerdict,
  formatPoints,
  formatRoundTotal,
  messageFor,
  errorText,
  hidesResume,
  isTerminalRecovery,
  shouldPollImmediately,
  clearsJoinCredential,
} from '../public/state.js';

const room = 'a'.repeat(36);
const appPath = fileURLToPath(new URL('../public/app.js', import.meta.url));
const view = (phase, round, extra = {}) => ({ phase, round, ...extra });

async function withGlobals(stubs, run) {
  const saved = new Map(Object.keys(stubs).map((name) => [name, globalThis[name]]));
  Object.assign(globalThis, stubs);
  try {
    return await run();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
}

function browserStubs({ hash = '', feedback = { dataset: {}, textContent: '' }, stage, localStorage } = {}) {
  const element = stage || { replaceChildren() {}, querySelector() { return {}; }, removeAttribute() {}, setAttribute() {}, addEventListener() {} };
  return {
    document: {
      querySelector: (selector) => ({ '#stage': element, '#seat': { textContent: '' }, '#feedback': feedback, '#announcement': { textContent: '' } })[selector],
      getElementById: () => ({ content: { cloneNode: () => ({}) } }),
      addEventListener() {},
      hidden: false,
    },
    window: { addEventListener() {} },
    location: { hash, origin: 'http://localhost' },
    history: { replaceState() {} },
    ...(localStorage ? { localStorage } : {}),
    setInterval: () => 0,
  };
}

test('room hash validation accepts only 36 lowercase hex characters', () => {
  assert.equal(isValidRoom(room), true);
  for (const invalid of ['', 'abc', 'a'.repeat(35), 'a'.repeat(37), 'A'.repeat(36), 'g'.repeat(36), null, undefined, 123]) {
    assert.equal(isValidRoom(invalid), false, `expected ${String(invalid)} to be invalid`);
  }
});

test('boot targets map empty hash, invalid hash, missing token and recoverable seat', () => {
  assert.deepEqual(resolveBootTarget(''), { view: 'home', room: '' });
  assert.deepEqual(resolveBootTarget('#'), { view: 'home', room: '' });
  assert.deepEqual(resolveBootTarget('#not-a-room'), { view: 'unavailable', reason: 'invalid_request', room: 'not-a-room' });
  assert.deepEqual(resolveBootTarget('#invalid', 'token'), { view: 'unavailable', reason: 'invalid_request', room: 'invalid' });
  assert.deepEqual(resolveBootTarget('#' + room), { view: 'invite', room });
  assert.deepEqual(resolveBootTarget('#' + room, null), { view: 'invite', room });
  assert.deepEqual(resolveBootTarget('#' + room, 'saved-token'), { view: 'recover', room });
});

test('monotonic view guard rejects round and phase regressions during polling', () => {
  assert.equal(isNewerView(undefined, view('waiting')), true);

  const roundTwoReveal = view('reveal', { number: 2 });
  assert.equal(isNewerView(roundTwoReveal, view('reveal', { number: 1 })), false);
  assert.equal(isNewerView(roundTwoReveal, view('entry', { number: 1 })), false);
  assert.equal(isNewerView(roundTwoReveal, view('entry', { number: 3 })), true);
  assert.equal(isNewerView(roundTwoReveal, view('reveal', { number: 2 })), true);

  for (let index = 1; index < PHASES.length; index++) {
    const earlier = view(PHASES[index], { number: 2 });
    const later = view(PHASES[index - 1], { number: 2 });
    assert.equal(isNewerView(earlier, later), false, `${PHASES[index]} should not regress to ${PHASES[index - 1]}`);
    assert.equal(isStaleView(earlier, later), true);
    assert.equal(isNewerView(later, earlier), true, `${PHASES[index - 1]} should advance to ${PHASES[index]}`);
  }
});

test('late entry poll cannot erase an already submitted ownWord', () => {
  const submitted = view('entry', { number: 2, ownWord: 'vento' });
  for (const ownWord of [undefined, null, '']) {
    const stale = view('entry', { number: 2, ownWord });
    assert.equal(isNewerView(submitted, stale), false);
    assert.equal(isStaleView(submitted, stale), true);
  }
  assert.equal(isNewerView(submitted, view('entry', { number: 2, ownWord: 'vento' })), true);
  assert.equal(isNewerView(submitted, view('entry', { number: 2, ownWord: 'mar' })), true);
  assert.equal(isNewerView(submitted, view('reveal', { number: 2 })), true);
  assert.equal(isNewerView(view('reveal', { number: 2 }), submitted), false);
});

test('verdict, score and winner formatting keep the player-facing wording', () => {
  assert.deepEqual(ROLES, ['Anfitrião', 'Convidado']);
  assert.equal(formatVerdict(null, 1, 2), '0 pontos');
  assert.equal(formatVerdict('vento', 1, 0), 'Aceita · +1 ponto (0 recusas)');
  assert.equal(formatVerdict('vento', 1, 1), 'Aceita · +1 ponto (1 recusa)');
  assert.equal(formatVerdict('vento', 0, 2), 'Rejeitada · 0 pontos (2 recusas)');
  assert.equal(formatPoints(1), '+1 ponto');
  assert.equal(formatPoints(0), '0 pontos');
  assert.equal(formatRoundTotal(0), 'Total da rodada: 0 pontos');
  assert.equal(formatRoundTotal(1), 'Total da rodada: 1 ponto');
  assert.equal(formatRoundTotal(3), 'Total da rodada: 3 pontos');
  assert.equal(formatWinner([2, 2]), 'A partida terminou empatada');
  assert.equal(formatWinner([0, 0]), 'A partida terminou empatada');
  assert.equal(formatWinner([3, 1]), 'Anfitrião venceu a partida');
  assert.equal(formatWinner([1, 3]), 'Convidado venceu a partida');
});

test('error mapping and storage fallback cover known, local storage and unknown codes', () => {
  for (const code of Object.keys(MESSAGES)) {
    assert.equal(messageFor(code), MESSAGES[code]);
  }
  assert.match(messageFor('local_storage'), /armazenamento neste navegador/);
  assert.equal(messageFor('unknown_code'), MESSAGES.storage_unavailable);
  assert.equal(messageFor(undefined), MESSAGES.storage_unavailable);
  assert.equal(messageFor('constructor'), MESSAGES.storage_unavailable);
  assert.equal(errorText('network', { retrying: true }), 'A conexão caiu. Tentaremos retomar a sala automaticamente.');
  assert.equal(errorText('network'), MESSAGES.network);
  assert.equal(errorText('local_storage', { retrying: true }), MESSAGES.local_storage);
  assert.equal(errorText('unknown_code', { retrying: true }), MESSAGES.storage_unavailable);

  for (const reason of ['room_missing', 'seat_required', 'invalid_request']) {
    assert.equal(hidesResume(reason), true);
  }
  assert.equal(hidesResume(undefined), false);
  assert.equal(hidesResume('network'), false);

  for (const code of ['room_missing', 'seat_required']) {
    assert.equal(isTerminalRecovery(code), true);
  }
  assert.equal(isTerminalRecovery('invalid_request'), false);

  for (const code of ['entry_closed', 'voting_closed', 'stale_round', 'already_submitted']) {
    assert.equal(shouldPollImmediately(code), true);
  }
  assert.equal(shouldPollImmediately('network'), false);

  for (const code of ['room_full', 'seat_required']) {
    assert.equal(clearsJoinCredential(code), true);
  }
  assert.equal(clearsJoinCredential('room_missing'), false);
});

test('public/app.js parses as a module and imports ./state.js compatible with script-src self', async () => {
  const source = readFileSync(appPath, 'utf8');
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /<script type="module" src="\/app\.js"><\/script>/);
  assert.match(source, /^import\s+\{[\s\S]+?\}\s+from\s+'\.\/state\.js';/m);
  const importBlock = source.match(/^import\s+\{([\s\S]+?)\}\s+from\s+'\.\/state\.js';/m);
  assert.ok(importBlock, 'app.js should import ./state.js');
  const stateModule = await import('../public/state.js');
  for (const entry of importBlock[1].split(',').map((name) => name.trim()).filter(Boolean)) {
    const imported = entry.split(/\s+as\s+/)[0].trim();
    assert.ok(imported in stateModule, `${imported} must be exported by public/state.js`);
  }

  const check = spawnSync(process.execPath, ['--check', appPath], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr || check.stdout);

  const feedback = { dataset: {}, textContent: '' };
  await withGlobals(browserStubs({ feedback }), async () => {
    await import('../public/app.js?module-load-smoke=1');
    assert.equal(feedback.textContent, '');
    assert.deepEqual(feedback.dataset, { tone: 'error' });
  });
});

test('boot maps blocked localStorage to the local_storage unavailable reason', async () => {
  const reason = {};
  const resume = {};
  const feedback = { dataset: {}, textContent: '' };
  const stage = {
    replaceChildren() {},
    querySelector(selector) {
      if (selector === '.reason') return reason;
      if (selector === '[data-action=resume]') return resume;
      return {};
    },
    removeAttribute() {},
    setAttribute() {},
    addEventListener() {},
  };
  const blockedStorage = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
    removeItem() { throw new Error('denied'); },
  };
  await withGlobals(browserStubs({ hash: '#' + room, feedback, stage, localStorage: blockedStorage }), async () => {
    await import('../public/app.js?storage-error-smoke=1');
    assert.equal(reason.textContent, MESSAGES.local_storage);
    assert.equal(resume.hidden, false);
    assert.equal(feedback.textContent, '');
  });
});
