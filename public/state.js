// Pure client state rules shared by public/app.js and offline tests.
// Keep this module free of DOM access and browser globals.

export const ROLES = ['Anfitrião', 'Convidado'];
export const PHASES = ['waiting', 'entry', 'reveal', 'result', 'final'];
export const MESSAGES = {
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

export function isValidRoom(id) {
  return typeof id === 'string' && ROOM_PATTERN.test(id);
}

export function resolveBootTarget(hash, token) {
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
  return PHASES.indexOf(phase);
}

// Guards polling against late responses that would roll the view backwards.
export function isNewerView(current, next) {
  const nextRound = roundNumber(next);
  const currentRound = roundNumber(current);
  if (nextRound < currentRound) return false;
  if (!current || nextRound > currentRound) return true;
  if (phaseRank(next.phase) < phaseRank(current.phase)) return false;
  if (next.phase === 'entry' && current.phase === 'entry' && current.round?.ownWord && !next.round?.ownWord) return false;
  return true;
}

export function isStaleView(current, next) {
  return !isNewerView(current, next);
}

export function formatWinner(scores) {
  const [host, guest] = scores;
  return host === guest ? 'A partida terminou empatada' : ROLES[host > guest ? 0 : 1] + ' venceu a partida';
}

export function formatVerdict(word, points, refusals = 0) {
  if (word === null) return '0 pontos';
  const votes = refusals === 1 ? '1 recusa' : refusals + ' recusas';
  return (points ? 'Aceita · +1 ponto' : 'Rejeitada · 0 pontos') + ' (' + votes + ')';
}

export function formatPoints(points) {
  return points ? '+1 ponto' : '0 pontos';
}

export function formatRoundTotal(total) {
  return 'Total da rodada: ' + total + (total === 1 ? ' ponto' : ' pontos');
}

export function messageFor(code) {
  return typeof code === 'string' && Object.hasOwn(MESSAGES, code) ? MESSAGES[code] : MESSAGES.storage_unavailable;
}

export function errorText(code, { retrying = false } = {}) {
  if (code === 'network' && retrying) return RETRY_MESSAGE;
  return messageFor(code);
}

export function hidesResume(reason) {
  return HIDDEN_RESUME_REASONS.includes(reason);
}

export function isTerminalRecovery(code) {
  return TERMINAL_RECOVERY_ERRORS.includes(code);
}

export function shouldPollImmediately(code) {
  return IMMEDIATE_POLL_ERRORS.includes(code);
}

export function clearsJoinCredential(code) {
  return JOIN_CREDENTIAL_ERRORS.includes(code);
}
