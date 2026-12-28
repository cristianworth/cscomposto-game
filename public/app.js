const roles = ['Anfitrião', 'Convidado'];
const phases = ['waiting', 'entry', 'reveal', 'result', 'final'];
const messages = {
  invalid_word: 'Use uma única palavra de letras, sem espaços, números ou hífens.',
  blocked_initial: 'Escolha uma palavra que comece com outra letra. C e S ficam de fora.',
  already_submitted: 'Sua resposta já foi guardada.',
  entry_closed: 'O tempo para enviar terminou.',
  voting_closed: 'O tempo para votar terminou.',
  host_only: 'O anfitrião inicia a próxima rodada.',
  stale_round: 'A rodada mudou. Acompanhe a tela atual.',
  invalid_vote: 'Você só pode recusar uma palavra enviada.',
  cannot_advance: 'A próxima rodada ainda não está disponível.',
  room_missing: 'O convite expirou ou a sala não existe.',
  room_full: 'Os dois assentos estão ocupados. Cada assento fica vinculado ao navegador e perfil usados para entrar; a sala expira após 24 horas.',
  seat_required: 'Este perfil não tem acesso ao assento. Ele fica vinculado ao navegador e perfil usados para entrar; a sala expira em 30 minutos se ninguém entrar, ou em 24 horas após a entrada. Volte ao início.',
  invalid_request: 'Confira se o link do convite está completo.',
  request_too_large: 'O envio é muito longo. Escreva uma palavra mais curta.',
  storage_unconfigured: 'O armazenamento da sala ainda precisa ser configurado.',
  storage_unavailable: 'A sala está indisponível. Tente novamente em instantes.',
  room_busy: 'A sala recebeu ações ao mesmo tempo. Tente novamente.',
  local_storage: 'Permita o armazenamento neste navegador para manter seu assento ao recarregar.',
  network: 'A conexão caiu. Tente novamente quando ela voltar.',
};

const ROOM_PATTERN = /^[a-f0-9]{36}$/;
const RETRY_MESSAGE = 'A conexão caiu. Tentaremos retomar a sala automaticamente.';
const HIDDEN_RESUME_REASONS = ['room_missing', 'seat_required', 'invalid_request'];
const TERMINAL_RECOVERY_ERRORS = ['room_missing', 'seat_required'];
const IMMEDIATE_POLL_ERRORS = ['entry_closed', 'voting_closed', 'stale_round', 'already_submitted'];
const JOIN_CREDENTIAL_ERRORS = ['room_full', 'seat_required'];

// Pure state rules live in this file so no extra module request is needed
// under the script-src 'self' CSP and the existing classic-script test harness.
function isValidRoom(id) {
  return typeof id === 'string' && ROOM_PATTERN.test(id);
}

function resolveBootTarget(hash, token) {
  const room = typeof hash === 'string' ? hash.slice(1) : '';
  if (!room) return { view: 'home', room };
  if (!isValidRoom(room)) return { view: 'unavailable', reason: 'invalid_request', room };
  if (!token) return { view: 'invite', room };
  return { view: 'recover', room };
}

function roundNumber(view) {
  return view?.round?.number ?? 0;
}

function phaseRank(phase) {
  return phases.indexOf(phase);
}

function isNewerView(current, next) {
  const nextRound = roundNumber(next);
  const currentRound = roundNumber(current);
  if (nextRound < currentRound) return false;
  if (!current || nextRound > currentRound) return true;
  if (phaseRank(next.phase) < phaseRank(current.phase)) return false;
  if (next.phase === 'entry' && current.phase === 'entry' && current.round?.ownWord && !next.round?.ownWord) return false;
  return true;
}

function isStaleView(current, next) {
  return !isNewerView(current, next);
}

function formatWinner(scores) {
  const [host, guest] = scores;
  return host === guest ? 'A partida terminou empatada' : roles[host > guest ? 0 : 1] + ' venceu a partida';
}

function formatVerdict(word, points, refusals = 0) {
  if (word === null) return '0 pontos';
  const votes = refusals === 1 ? '1 recusa' : refusals + ' recusas';
  return (points ? 'Aceita · +1 ponto' : 'Rejeitada · 0 pontos') + ' (' + votes + ')';
}

function formatPoints(points) {
  return points ? '+1 ponto' : '0 pontos';
}

function formatRoundTotal(total) {
  return 'Total da rodada: ' + total + (total === 1 ? ' ponto' : ' pontos');
}

function messageFor(code) {
  return typeof code === 'string' && Object.hasOwn(messages, code) ? messages[code] : messages.storage_unavailable;
}

function errorText(code, { retrying = false } = {}) {
  if (code === 'network' && retrying) return RETRY_MESSAGE;
  return messageFor(code);
}

function hidesResume(reason) {
  return HIDDEN_RESUME_REASONS.includes(reason);
}

function isTerminalRecovery(code) {
  return TERMINAL_RECOVERY_ERRORS.includes(code);
}

function shouldPollImmediately(code) {
  return IMMEDIATE_POLL_ERRORS.includes(code);
}

function clearsJoinCredential(code) {
  return JOIN_CREDENTIAL_ERRORS.includes(code);
}

const clientState = {
  ROLES: roles,
  PHASES: phases,
  MESSAGES: messages,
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
};
if (typeof globalThis !== 'undefined') globalThis.__csCompuestoState = clientState;

const hasDocument = typeof document !== 'undefined';
const stage = hasDocument ? document.querySelector('#stage') : null;
const badge = hasDocument ? document.querySelector('#seat') : null;
const feedback = hasDocument ? document.querySelector('#feedback') : null;
const announcement = hasDocument ? document.querySelector('#announcement') : null;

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

if (hasDocument) {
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
}
