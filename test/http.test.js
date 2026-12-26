import test from 'node:test';
import assert from 'node:assert/strict';
import { gameEndpoint, versionEndpoint } from '../server/http.js';

const endpoint = gameEndpoint({});
const url = 'http://localhost/api/game';

async function expectError(response, status, error) {
  assert.equal(response.status, status);
  assert.deepEqual(await response.json(), { error });
}

test('endpoints reject unsupported methods with Allow headers', async () => {
  const game = await endpoint(new Request(url));
  assert.equal(game.headers.get('allow'), 'POST');
  await expectError(game, 405, 'method_not_allowed');

  const version = versionEndpoint(new Request('http://localhost/api/version', { method: 'POST' }));
  assert.equal(version.headers.get('allow'), 'GET');
  await expectError(version, 405, 'method_not_allowed');
});

test('game endpoint requires JSON content', async () => {
  const response = await endpoint(new Request(url, {
    method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}',
  }));
  await expectError(response, 415, 'json_required');
});

test('game endpoint rejects oversized content-length', async () => {
  const response = await endpoint(new Request(url, {
    method: 'POST', headers: { 'content-type': 'application/json', 'content-length': '9000' }, body: '{}',
  }));
  await expectError(response, 413, 'request_too_large');
});

test('game endpoint rejects oversized streamed bodies without content-length', async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(4096));
      controller.enqueue(new Uint8Array(4097));
      controller.close();
    },
  });
  const response = await endpoint(new Request(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body, duplex: 'half',
  }));
  await expectError(response, 413, 'request_too_large');
});

test('game endpoint rejects malformed JSON and invalid UTF-8', async () => {
  for (const body of ['{', new Uint8Array([0xc3, 0x28])]) {
    const response = await endpoint(new Request(url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body,
    }));
    await expectError(response, 400, 'invalid_request');
  }
});
