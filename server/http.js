import { GameError, handleGame } from './game.js';

const LIMIT = 8192;
const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const reply = (payload, status = 200, extra = {}) =>
  Response.json(payload, { status, headers: { ...headers, ...extra } });

async function readJSON(request) {
  const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json' || !request.body) throw new GameError(415, 'json_required');
  if (Number(request.headers.get('content-length')) > LIMIT) throw new GameError(413, 'request_too_large');
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > LIMIT) {
      void reader.cancel().catch(() => {});
      throw new GameError(413, 'request_too_large');
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new GameError(400, 'invalid_request');
  }
}

export function gameEndpoint(store) {
  return async (request) => {
    if (request.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405, { Allow: 'POST' });
    if (!store) return reply({ error: 'storage_unconfigured' }, 503);
    try {
      return reply(await handleGame(store, await readJSON(request)));
    } catch (error) {
      if (error instanceof GameError) return reply({ error: error.code }, error.status);
      return reply({ error: 'storage_unavailable' }, 503);
    }
  };
}

export function versionEndpoint(request, env = process.env) {
  if (request.method !== 'GET') return reply({ error: 'method_not_allowed' }, 405, { Allow: 'GET' });
  const sha = [env.VERCEL_GIT_COMMIT_SHA, env.CSCOMPOSTO_DEPLOY_SHA]
    .find((value) => typeof value === 'string' && /^[a-f0-9]{40}$/i.test(value) && value.length === 40);
  return sha ? reply({ sha }) : reply({ error: 'version_unconfigured' }, 503);
}
