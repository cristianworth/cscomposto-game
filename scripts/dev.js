import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { readFile } from 'node:fs/promises';
import game from '../api/game.js';
import version from '../api/version.js';
import { gameEndpoint } from '../server/http.js';
import { createMemoryStore } from './memory-store.js';

const storage = process.argv.slice(2);
if (storage.length > 1 || (storage.length && !['--memory', '--upstash'].includes(storage[0]))) {
  throw new Error('Uso: npm run dev -- [--memory | --upstash]');
}
const memory = storage[0] !== '--upstash';
if (memory && (process.env.VERCEL || process.env.NODE_ENV === 'production')) {
  throw new Error('O armazenamento em memória só pode ser usado no desenvolvimento local.');
}
const gameHandler = memory ? gameEndpoint(createMemoryStore()) : game.fetch;
const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url)));
const headers = Object.fromEntries(config.headers[0].headers.map(({ key, value }) => [key, value]));
const files = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/state.js', ['state.js', 'text/javascript']],
  ['/styles.css', ['styles.css', 'text/css']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
]);

const server = createServer(async (incoming, outgoing) => {
  try {
    const url = new URL(incoming.url, 'http://localhost');
    const method = incoming.method;
    if (url.pathname === '/api/game' || url.pathname === '/api/version') {
      const body = method === 'GET' || method === 'HEAD' ? undefined : Readable.toWeb(incoming);
      const request = new Request(url, { method, headers: incoming.headers, body, duplex: 'half' });
      const response = await (url.pathname === '/api/game' ? gameHandler : version.fetch)(request);
      const bytes = Buffer.from(await response.arrayBuffer());
      outgoing.writeHead(response.status, { ...headers, ...Object.fromEntries(response.headers) });
      outgoing.end(bytes);
      return;
    }
    const file = files.get(url.pathname);
    if (!file || (method !== 'GET' && method !== 'HEAD')) {
      outgoing.writeHead(404, headers).end();
      return;
    }
    const [path, contentType] = file;
    const content = await readFile(new URL('../public/' + path, import.meta.url));
    outgoing.writeHead(200, { ...headers, 'Content-Type': contentType + '; charset=utf-8' });
    outgoing.end(method === 'HEAD' ? undefined : content);
  } catch {
    outgoing.writeHead(500, headers).end();
  }
});

const port = Number(process.env.PORT ?? 3000);
server.listen(port, '127.0.0.1', () => {
  console.log('CS Composto em http://localhost:' + server.address().port + (memory ? ' (memória descartável)' : ' (Upstash)'));
});
