import assert from 'node:assert/strict';

const scenarios = [
  { base: 'vento', words: ['brisa', 'rajada'], votes: [1, 1], scores: [1, 0] },
  { base: 'brisa', words: ['leveza', 'aragem'], votes: [0, 0], scores: [1, 1] },
  { base: 'aragem', words: ['frescor', 'nuvem'], votes: [0, null], scores: [2, 2] },
  { base: 'frescor', words: ['orvalho', 'névoa'], votes: [null, null], scores: [3, 3] },
  { base: 'névoa', words: ['neblina', 'manhã'], votes: [null, null], scores: [4, 4] },
];

function board() {
  const text = (selector) => document.querySelector(selector)?.textContent.trim() ?? null;
  const advance = document.querySelector('#stage [data-action=advance]');
  return {
    seat: text('#seat'), round: text('#stage .round-label'), base: text('#stage .base'),
    heading: text('#stage h2'), feedback: text('#feedback'), hasEntry: !!document.querySelector('#word'),
    words: [...document.querySelectorAll('#stage .answer-word')].map((el) => el.textContent),
    scores: [...document.querySelectorAll('#stage [data-score]')].map((el) => Number(el.textContent)),
    advance: !!advance && !advance.hidden,
    busy: document.querySelector('#stage').hasAttribute('aria-busy'),
  };
}

function click(selector) {
  const element = document.querySelector(selector);
  if (!element || element.hidden || element.offsetParent === null) throw new Error('Control is not visible');
  element.click();
  return true;
}

function submit(word) {
  document.querySelector('#word').value = word;
  document.querySelector('#entry-form').requestSubmit();
  return true;
}

async function privateGuestView(firstWord) {
  const room = location.hash.slice(1);
  const token = localStorage.getItem('cscomposto:seat:' + room);
  const response = await fetch('/api/game', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'state', room, token }),
  });
  const text = await response.text();
  const data = JSON.parse(text);
  return {
    status: response.status, phase: data.phase, seat: data.seat, ownWordIsNull: data.round?.ownWord === null,
    hasWords: Object.hasOwn(data.round ?? {}, 'words'), containsFirstWord: text.includes(firstWord),
  };
}

export async function driveGame({ orca, origin, tabs, waitFor, observe, checkpoint }) {
  const [host, guest] = tabs;
  const home = origin + '/';
  let invite;
  const evaluate = (page, url, fn, ...args) => {
    const guard = url ? ['--expect-url', url] : [];
    const { result } = orca('eval', '--page', page, ...guard, '--expression',
      `(async () => ({value: await (${fn.toString()})(...${JSON.stringify(args)})}))()`);
    return JSON.parse(result).value;
  };
  const play = (page, fn, ...args) => evaluate(page, invite, fn, ...args);
  const waitBoard = (page, predicate, timeout) => waitFor(() => {
    const view = play(page, board);
    return !view.busy && predicate(view) && view;
  }, timeout);
  const ready = (page) => evaluate(page, home, () => ({ empty: localStorage.length === 0,
    home: !!document.querySelector('#stage [data-action=create]') }));

  checkpoint('two fresh contexts');
  for (const page of tabs) assert.deepEqual(ready(page), { empty: true, home: true });
  evaluate(host, home, click, '#stage [data-action=create]');
  invite = await waitFor(() => evaluate(host, null, (expectedOrigin) =>
    location.origin === expectedOrigin ? document.querySelector('#stage #invite-link')?.value : null, origin));
  assert.match(invite, new RegExp('^' + home.replaceAll('.', '\\.') + '#[a-f0-9]{36}$'));
  orca('goto', '--page', guest, '--url', invite);
  assert.equal(play(guest, () => localStorage.length), 0);
  play(guest, click, '#stage [data-action=join]');
  const hostEntry = await waitBoard(host, (view) => view.hasEntry);
  const guestEntry = await waitBoard(guest, (view) => view.hasEntry);
  assert.equal(hostEntry.seat, 'Você é o anfitrião');
  assert.equal(guestEntry.seat, 'Você é o convidado');
  observe('invite and seats', { contexts: 2, storageInitiallyEmpty: true, roles: [hostEntry.seat, guestEntry.seat] });

  for (const [index, scenario] of scenarios.entries()) {
    const round = index + 1;
    checkpoint('round ' + round + ' entry');
    for (const page of tabs) {
      const view = await waitBoard(page, ({ hasEntry, round: label }) => hasEntry && label === `Rodada ${round} de 5`);
      assert.equal(view.base, scenario.base);
    }
    if (index === 0) {
      play(host, submit, 'Céu');
      await waitBoard(host, ({ feedback }) => feedback?.includes('C e S ficam de fora'));
      observe('blocked initial', { word: 'Céu', rejected: true });
    }
    play(host, submit, scenario.words[0]);
    await waitBoard(host, ({ heading }) => heading === 'Palavra guardada');
    if (index === 0) {
      checkpoint('pre-reveal secrecy');
      const guestView = play(guest, board);
      assert.equal(guestView.hasEntry, true);
      assert.deepEqual(guestView.words, []);
      const api = play(guest, privateGuestView, scenario.words[0]);
      assert.deepEqual(api, { status: 200, phase: 'entry', seat: 1, ownWordIsNull: true,
        hasWords: false, containsFirstWord: false });
      observe('pre-reveal secrecy', { guestWords: guestView.words, guestApi: api });
    }
    play(guest, submit, scenario.words[1]);
    for (const page of tabs) {
      const view = await waitBoard(page, ({ heading }) => heading === 'Respostas reveladas');
      assert.deepEqual(view.words, scenario.words);
    }
    observe('reveal', { round, base: scenario.base, words: scenario.words, contexts: 2 });

    checkpoint('round ' + round + ' votes and result');
    for (const [seat, vote] of scenario.votes.entries()) {
      if (vote === null) continue;
      const page = tabs[seat];
      const selector = '#stage input[data-target="' + vote + '"]';
      play(page, click, selector);
      await waitFor(() => play(page, (target) => !document.querySelector('#stage').hasAttribute('aria-busy')
        && document.querySelector(target)?.checked, selector));
      if (index === 0 && page === guest) {
        orca('reload', '--page', guest, '--expect-url', invite);
        const reloaded = await waitBoard(guest, ({ heading }) => heading === 'Respostas reveladas');
        assert.equal(reloaded.seat, 'Você é o convidado');
        assert.equal(play(guest, (target) => document.querySelector(target)?.checked, selector), true);
        observe('guest reload', { round, seatRestored: true, voteRestored: true, target: vote });
      }
    }

    const expectedHeading = round === 5 ? 'A partida terminou empatada' : 'Resultado da rodada';
    for (const [seat, page] of tabs.entries()) {
      const view = await waitBoard(page, ({ heading }) => heading === expectedHeading, 40_000);
      assert.deepEqual(view.scores, scenario.scores);
      assert.equal(view.advance, round < 5 && seat === 0);
    }
    observe('round result', { round, scores: scenario.scores, votesBySeat: scenario.votes,
      advance: round < 5 ? 'host only' : 'finished', contexts: 2 });
    if (round < 5) play(host, click, '#stage [data-action=advance]');
  }
}
