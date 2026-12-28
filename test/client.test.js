import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import * as stateModule from '../public/state.js';

const importPattern = /^import\s+(\{[^}]+\})\s+from\s+['"]\.\/state\.js['"];?\s*$/m;
const rawSource = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
if (!importPattern.test(rawSource)) throw new Error('public/app.js must import ./state.js');
const source = rawSource.replace(importPattern, (_, bindings) => `const ${bindings.replace(/\s+as\s+/g, ': ')} = globalThis.__state;`);
const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const room = 'a'.repeat(36);

function client(responses = [], saved = {}) {
  const values = new Map(Object.entries(saved));
  const elements = { '#seat': {}, '#feedback': { dataset: {}, textContent: '' }, '#announcement': {} };
  const reason = {}, resume = {};
  const stage = { replaceChildren() {}, querySelector(selector) { return selector === '.reason' ? reason : resume; }, removeAttribute() {}, setAttribute() {}, addEventListener() {} };
  elements['#stage'] = stage;
  const context = vm.createContext({
    document: { querySelector: (selector) => elements[selector], getElementById: () => ({ content: { cloneNode: () => ({}) } }), addEventListener() {}, hidden: false },
    window: { addEventListener() {} }, location: { hash: '', origin: 'http://localhost' }, history: { replaceState() {} },
    localStorage: { getItem: (key) => values.get(key) || null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) },
    crypto: webcrypto, Uint8Array, AbortSignal, performance, setTimeout: () => 1, clearTimeout() {}, setInterval() {},
    fetch: async () => { const response = responses.shift(); if (response instanceof Error) throw response; return { ok: !response.error, json: async () => response }; },
    __state: stateModule,
  });
  vm.runInContext(source, context);
  vm.runInContext('render = () => {}', context);
  context.location.hash = '#' + room;
  return { context, values, reason, resume, feedback: elements['#feedback'], run: (code) => vm.runInContext(code, context) };
}

const key = 'cscomposto:seat:' + room;
const view = (phase, round) => ({ room, phase, round, seat: 0, serverNow: 0 });

test('reload restores the server phase, round, word and votes for the stored seat', async () => {
  for (const original of [view('entry', { number: 2, ownWord: 'vento' }), view('reveal', { number: 2, ownVotes: [true, false] })]) {
    const c = client([original], { [key]: 'saved' });
    await c.run('boot()');
    assert.deepEqual(JSON.parse(c.run('JSON.stringify(state)')), original);
    assert.equal(c.run('token'), 'saved');
  }
});

test('terminal recovery errors hide retry and direct the player away', async () => {
  for (const error of ['room_missing', 'seat_required', 'invalid_request']) {
    const c = client([{ error }], { [key]: 'saved' });
    await c.run('boot()');
    assert.equal(c.resume.hidden, true);
    assert.ok(c.reason.textContent);
    if (error === 'seat_required') {
      assert.match(c.reason.textContent, /30 minutos/);
      assert.match(c.reason.textContent, /24 horas/);
    }
  }
});

test('failed join removes its provisional credential', async () => {
  for (const error of ['room_full', 'seat_required']) {
    const c = client([{ error }]);
    await c.run('boot()');
    await c.run("run('join')");
    assert.equal(c.values.has(key), false);
    assert.equal(c.run('token'), null);
  }
});

test('network recovery reports automatic retry and clears the warning on success', async () => {
  const initial = view('entry', { number: 1, ownWord: null });
  const c = client([initial, new Error('offline'), initial], { [key]: 'saved' });
  await c.run('boot()');
  c.feedback.textContent = 'Previous notice';
  await c.run('refresh()');
  assert.match(c.feedback.textContent, /automaticamente/);
  assert.equal(c.feedback.dataset.tone, 'connection');
  await c.run('refresh()');
  assert.equal(c.feedback.textContent, '');
});

test('boot network failure offers manual retry and lobby explains seat and expiry', async () => {
  const c = client([new Error('offline')], { [key]: 'saved' });
  await c.run('boot()');
  assert.match(c.reason.textContent, /Tente novamente/);
  assert.equal(c.resume.hidden, false);
  for (const id of ['invite', 'waiting']) {
    const section = html.match(new RegExp(`<template id="${id}">([\\s\\S]*?)</template>`))[1];
    assert.match(section, /navegador e perfil/);
    assert.match(section, /30 minutos/);
    assert.match(section, /24 horas/);
    assert.match(section, /Voltar ao início/);
  }
});
