import {
  ROLES as roles,
  resolveBootTarget,
  isNewerView,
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
} from './state.js';

const stage = document.querySelector('#stage');
const badge = document.querySelector('#seat');
const feedback = document.querySelector('#feedback');
const announcement = document.querySelector('#announcement');

const pendingKey = 'cscomposto:creating';
const roomKey = (id) => 'cscomposto:seat:' + id;
const storage = (operation) => {
  try {
    return operation(localStorage);
  } catch {
    throw new Error('local_storage');
  }
};

let room, token, state, layout, poll, clockOrigin;
let session = 0;
let mutation = 0;
let busy = false;
let loadingState = false;

function clone(id) {
  return document.getElementById(id).content.cloneNode(true);
}

function say(text = '', tone = 'error') {
  feedback.dataset.tone = tone;
  feedback.textContent = text;
}

function randomToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function request(action, options, credential = token) {
  let response;
  try {
    response = await fetch('/api/game', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room, token: credential, action, ...options }),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new Error('network');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.phase) throw new Error(data.error || 'storage_unavailable');
  return data;
}

function show(id, reason) {
  layout = id;
  stage.replaceChildren(clone(id));
  if (reason) stage.querySelector('.reason').textContent = messageFor(reason);
  if (id === 'unavailable') stage.querySelector('[data-action=resume]').hidden = hidesResume(reason);
  badge.textContent = !state ? 'Jogo para duas pessoas' : 'Você é ' + (state.seat === 0 ? 'o anfitrião' : 'o convidado');
}

function renderAnswers(container, view) {
  const { words, points, ownVotes, refusals } = view.round;
  for (let index = 0; index < words.length; index++) {
    const answer = clone('answer');
    answer.querySelector('.author').textContent = roles[index] + (view.seat === index ? ' (você)' : '');
    answer.querySelector('.answer-word').textContent = words[index] || 'Sem resposta';
    const vote = answer.querySelector('.vote');
    vote.hidden = Boolean(points) || words[index] === null;
    vote.querySelector('input').dataset.target = index;
    vote.querySelector('input').setAttribute('aria-label', 'Recusar a palavra do ' + roles[index].toLowerCase());
    vote.querySelector('input').checked = ownVotes[index];
    const verdict = answer.querySelector('.verdict');
    if (points) {
      answer.querySelector('.answer').dataset.point = points[index];
      verdict.textContent = formatVerdict(words[index], points[index], refusals[index]);
    } else {
      verdict.hidden = true;
    }
    container.append(answer);
  }
}

function renderHistory(container, history) {
  for (const entry of history) {
    const round = clone('history-round');
    round.querySelector('.history-number').textContent = 'Rodada ' + entry.number;
    round.querySelector('.history-base').textContent = entry.base ?? '';
    const rows = round.querySelectorAll('.history-word');
    let total = 0;
    for (let index = 0; index < rows.length; index++) {
      const word = entry.words?.[index] ?? null;
      const points = entry.points?.[index] ?? 0;
      total += points;
      rows[index].dataset.point = points;
      rows[index].querySelector('.history-author').textContent = roles[index];
      rows[index].querySelector('.history-text').textContent = word || 'Sem resposta';
      rows[index].querySelector('.history-points').textContent = formatPoints(points);
    }
    round.querySelector('.history-total').textContent = formatRoundTotal(total);
    container.append(round);
  }
}

function updateTimer() {
  const timer = stage.querySelector('.timer');
  if (!timer || !state?.deadline) return;
  const seconds = Math.max(0, Math.ceil((state.deadline - clockOrigin.server - (performance.now() - clockOrigin.local)) / 1000));
  timer.querySelector('.seconds').textContent = seconds;
  timer.querySelector('progress').value = seconds;
}

function render(view) {
  if (view.phase === 'waiting') {
    if (layout !== 'waiting') {
      show('waiting');
      stage.querySelector('#invite-link').value = location.origin + '/#' + view.room;
    }
    return;
  }

  const { round } = view;
  const panel = view.phase === 'entry' && round.ownWord ? 'submitted' : view.phase;
  const key = round.number + ':' + panel;
  if (layout !== key) {
    const focusWasInside = stage.contains(document.activeElement);
    show('board');
    layout = key;
    stage.querySelector('.round-label').textContent = 'Rodada ' + round.number + ' de ' + view.totalRounds;
    stage.querySelector('.base').textContent = round.base;
    stage.querySelector('.priority').textContent = 'Prioridade da rodada: ' + roles[round.priority].toLowerCase();
    stage.querySelector('.timer').hidden = !view.deadline;
    for (let index = 0; index < roles.length; index++) {
      stage.querySelector('[data-score="' + index + '"]').textContent = view.scores[index];
    }
    const body = stage.querySelector('.board-body');
    body.append(clone(panel));
    if (panel === 'submitted') body.querySelector('.own-word').textContent = round.ownWord;
    if (round.words) renderAnswers(body.querySelector('.answers'), view);
    if (panel === 'result') {
      body.querySelector('[data-action=advance]').hidden = view.seat !== 0;
      body.querySelector('.awaiting').hidden = view.seat === 0;
    }
    if (panel === 'final') {
      body.querySelector('.winner').textContent = formatWinner(view.scores);
      const history = view.history ?? [];
      const section = body.querySelector('.history');
      section.hidden = history.length === 0;
      renderHistory(section.querySelector('.history-list'), history);
    }
    const heading = body.querySelector('h2');
    announcement.textContent = 'Rodada ' + round.number + '. ' + heading.textContent;
    if (focusWasInside) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }
  if (panel === 'reveal') {
    for (const toggle of stage.querySelectorAll('[data-target]')) {
      toggle.checked = round.ownVotes[Number(toggle.dataset.target)];
    }
  }
  updateTimer();
}

function accept(view) {
  if (!isNewerView(state, view)) return;
  state = view;
  clockOrigin = { server: view.serverNow, local: performance.now() };
  render(view);
}

function schedule(delay = state?.phase === 'result' ? 4000 : 2500) {
  clearTimeout(poll);
  if (state && !busy && !document.hidden && state.phase !== 'final') poll = setTimeout(refresh, delay);
}

async function refresh() {
  if (!state || loadingState || document.hidden || busy || state.phase === 'final') return;
  const current = session;
  const version = mutation;
  loadingState = true;
  let delay;
  try {
    const view = await request('state');
    if (current !== session || version !== mutation) return;
    if (feedback.dataset.tone === 'connection') say();
    accept(view);
  } catch (error) {
    if (current !== session || version !== mutation) return;
    if (isTerminalRecovery(error.message)) {
      state = null;
      show('unavailable', error.message);
      return;
    }
    delay = 5000;
    say(errorText(error.message, { retrying: true }), 'connection');
  } finally {
    if (current === session) {
      loadingState = false;
      if (version === mutation) schedule(delay);
    }
  }
}

async function boot() {
  const current = ++session;
  clearTimeout(poll);
  state = null;
  layout = null;
  token = null;
  busy = false;
  loadingState = false;
  stage.removeAttribute('aria-busy');
  announcement.textContent = '';
  badge.textContent = 'Jogo para duas pessoas';
  const gate = resolveBootTarget(location.hash);
  room = gate.room;
  say();
  if (gate.view === 'home') {
    show('home');
    return;
  }
  if (gate.view === 'unavailable') {
    show('unavailable', gate.reason);
    return;
  }
  try {
    token = storage((local) => local.getItem(roomKey(room)));
    const target = resolveBootTarget(location.hash, token);
    if (target.view === 'invite') {
      show('invite');
      return;
    }
    stage.textContent = 'Recuperando seu assento…';
    const view = await request('state');
    if (current !== session) return;
    accept(view);
    schedule();
  } catch (error) {
    if (current !== session) return;
    show('unavailable', error.message);
  }
}

async function run(action, fields = {}, trigger) {
  if (busy) return;
  const current = session;
  mutation++;
  busy = true;
  if (trigger) trigger.disabled = true;
  clearTimeout(poll);
  say();
  stage.setAttribute('aria-busy', 'true');
  let nextPoll;
  try {
    if (action === 'create') {
      const pending = storage((local) => {
        const saved = local.getItem(pendingKey) || randomToken();
        local.setItem(pendingKey, saved);
        return saved;
      });
      const view = await request('create', {}, pending);
      if (current !== session) return;
      storage((local) => {
        local.setItem(roomKey(view.room), pending);
        local.removeItem(pendingKey);
      });
      room = view.room;
      token = pending;
      history.replaceState(null, '', '/#' + room);
      accept(view);
    } else {
      if (action === 'join' && !token) {
        token = randomToken();
        storage((local) => local.setItem(roomKey(room), token));
      }
      const view = await request(action, fields);
      if (current === session) accept(view);
    }
  } catch (error) {
    if (current !== session) return;
    if (action === 'join' && clearsJoinCredential(error.message)) {
      storage((local) => local.removeItem(roomKey(room)));
      token = null;
    }
    say(errorText(error.message, { retrying: Boolean(state) }), error.message === 'network' && state ? 'connection' : 'error');
    if (state?.phase === 'reveal') render(state);
    nextPoll = shouldPollImmediately(error.message) ? 0 : undefined;
  } finally {
    if (trigger?.isConnected) trigger.disabled = false;
    if (current === session) {
      busy = false;
      stage.removeAttribute('aria-busy');
      schedule(nextPoll);
    }
  }
}

stage.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const { action } = button.dataset;
  if (action === 'resume') {
    void boot();
  } else if (action === 'copy') {
    const link = stage.querySelector('#invite-link');
    try {
      await navigator.clipboard.writeText(link.value);
      if (link.isConnected) say('Convite copiado.', 'notice');
    } catch {
      if (!link.isConnected) return;
      link.focus();
      link.select();
      say('Link selecionado. Copie para enviar o convite.', 'notice');
    }
  } else {
    void run(action, { round: state?.round?.number }, button);
  }
});

stage.addEventListener('submit', (event) => {
  event.preventDefault();
  void run('submit', { word: event.target.elements.word.value, round: state.round.number }, event.submitter || event.target.querySelector('[type=submit]'));
});

stage.addEventListener('change', (event) => {
  if (!('target' in event.target.dataset) || state?.phase !== 'reveal') return;
  const target = Number(event.target.dataset.target);
  if (busy) {
    event.target.checked = state.round.ownVotes[target];
    return;
  }
  void run('vote', { target, refused: event.target.checked, round: state.round.number });
});

document.addEventListener('visibilitychange', () => {
  clearTimeout(poll);
  if (!document.hidden) void refresh();
});
window.addEventListener('hashchange', boot);
setInterval(() => { if (!document.hidden) updateTimer(); }, 250);
void boot();
