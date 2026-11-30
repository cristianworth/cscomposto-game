import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { driveGame } from './verification/browser.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const evidenceRoot = join(root, 'tmp', 'game-verification');
const [command, runName] = process.argv.slice(2);
const run = /^[a-zA-Z0-9_-]+$/.test(runName ?? '') ? join(evidenceRoot, runName) : null;
const steps = ['launch', 'doctor', 'drive', 'evidence', 'cleanup'];
let checkpoint = command;

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
const read = (folder, name) => JSON.parse(readFileSync(join(folder, name + '.json'), 'utf8'));
const write = (folder, name, value) => writeFileSync(join(folder, name + '.json'), JSON.stringify(value), { mode: 0o600 });
const mark = (folder, stage, result, details) => appendFileSync(join(folder, 'evidence.jsonl'),
  JSON.stringify({ at: new Date().toISOString(), stage, result, ...details }) + '\n', { mode: 0o600 });
const stopPath = (folder) => join(folder, 'stop');
const orca = (...args) => {
  let reply;
  try {
    reply = JSON.parse(execFileSync(process.env.ORCA_CLI_COMMAND || 'orca',
      [...args, '--environment', 'local', '--json'], {
        cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 12_000,
      }));
  } catch {
    throw new Error('Orca command failed: ' + args.slice(0, 2).filter((value) => !value.startsWith('--')).join(' '));
  }
  if (!reply.ok) throw new Error('Orca did not confirm the command.');
  return reply.result;
};

async function waitFor(check, timeout = 10_000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const result = await check();
    if (result) return result;
    await delay(250);
  }
  throw new Error('Verification timeout.');
}

async function launch() {
  assert.match(process.versions.node, /^24\./);
  assert.equal(git('status', '--porcelain'), '', 'Use a clean checkout.');
  orca('ports', '--worktree', 'path:' + root);
  const sha = git('rev-parse', 'HEAD');
  mkdirSync(evidenceRoot, { recursive: true });
  const folder = mkdtempSync(join(evidenceRoot, 'run-'));
  write(folder, 'target', { sha });
  mark(folder, 'launch', 'started', { sha, node: process.version, platform: process.platform,
    command: 'node scripts/dev.js --memory (PORT=0)', isolation: 'IPv4 loopback, disposable memory' });
  const worker = spawn(process.execPath, [fileURLToPath(import.meta.url), 'serve-local', basename(folder)],
    { cwd: root, detached: true, stdio: 'ignore', windowsHide: true });
  worker.unref();
  console.log('Run ' + basename(folder));
  try {
    const { origin } = await waitFor(() => existsSync(join(folder, 'server.json')) && read(folder, 'server'));
    mark(folder, 'launch', 'passed', { origin });
    console.log(origin);
  } catch (error) {
    writeFileSync(stopPath(folder), '');
    throw error;
  }
}

async function serve() {
  const { sha } = read(run, 'target');
  const env = { ...process.env, PORT: '0', CSCOMPOSTO_DEPLOY_SHA: sha };
  for (const key of Object.keys(env)) {
    if (/^(vercel|node_env$|node_options$|upstash_|kv_rest_)/i.test(key)) delete env[key];
  }
  const child = spawn(process.execPath, ['scripts/dev.js', '--memory'], {
    cwd: root, env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
  });
  child.stdout.setEncoding('utf8');
  let startup = '';
  child.stdout.on('data', (chunk) => {
    if (startup.length > 1000 || existsSync(join(run, 'server.json'))) return;
    startup += chunk;
    const port = startup.match(/http:\/\/localhost:(\d+)/)?.[1];
    if (port) write(run, 'server', { origin: 'http://127.0.0.1:' + port });
  });
  const timer = setInterval(() => { if (existsSync(stopPath(run))) child.kill(); }, 250);
  const expiry = setTimeout(() => child.kill(), 15 * 60 * 1000);
  try {
    const [code, signal] = await once(child, 'exit');
    mark(run, 'server-stop', 'stopped', { code, signal });
  } finally {
    clearInterval(timer);
    clearTimeout(expiry);
  }
}

async function doctor() {
  assert.match(process.versions.node, /^24\./);
  assert.equal(git('status', '--porcelain'), '');
  const { sha } = read(run, 'target');
  assert.equal(git('rev-parse', 'HEAD'), sha);
  const { origin } = read(run, 'server');
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const version = await fetch(origin + '/api/version', { redirect: 'error', signal: AbortSignal.timeout(3000) });
  assert.equal(version.status, 200);
  assert.equal(version.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await version.json(), { sha });
  assert.ok(Array.isArray(orca('tab', 'profile', 'list').profiles));
  mark(run, 'doctor', 'passed', { sha, origin, command: 'GET /api/version and Orca profile discovery' });
  return origin;
}

function resources() {
  return existsSync(join(run, 'browser.json')) ? read(run, 'browser') : [];
}

async function drive() {
  const origin = await doctor();
  const owned = resources();
  assert.equal(owned.length, 0, 'Start a new run for another journey.');
  for (const role of ['host', 'guest']) {
    checkpoint = 'create isolated browser context (' + role + ')';
    const label = 'CS Composto ' + basename(run) + ' ' + role;
    const { profile } = orca('tab', 'profile', 'create', '--scope', 'isolated', '--label', label);
    assert.ok(profile?.id);
    const resource = { profile: profile.id, label };
    owned.push(resource);
    write(run, 'browser', owned);
    const tab = orca('tab', 'create', '--url', origin + '/', '--profile', profile.id,
      '--worktree', 'path:' + root);
    assert.ok(tab.browserPageId);
    resource.page = tab.browserPageId;
    write(run, 'browser', owned);
  }
  await driveGame({ orca, origin, tabs: owned.map(({ page }) => page), waitFor,
    observe(action, details) {
      mark(run, action, 'passed', details);
    }, checkpoint(action) { checkpoint = action; },
  });
  mark(run, 'drive', 'passed', { scope: 'Five browser rounds with two independent Orca profiles' });
}

async function cleanup() {
  const owned = resources();
  let failures = 0;
  for (const resource of owned) {
    try {
      const profiles = orca('tab', 'profile', 'list').profiles;
      const profile = profiles.find(({ id }) => id === resource.profile);
      if (!profile) continue;
      if (profile.label !== resource.label) throw new Error('Profile identity changed.');
      if (resource.page) {
        const { tabs } = orca('tab', 'list', '--worktree', 'path:' + root);
        if (tabs.some(({ browserPageId }) => browserPageId === resource.page)) {
          orca('tab', 'close', '--page', resource.page, '--worktree', 'path:' + root);
        }
      }
      orca('tab', 'profile', 'delete', '--profile', resource.profile);
      assert.ok(!orca('tab', 'profile', 'list').profiles.some(({ id }) => id === resource.profile));
    } catch {
      failures++;
    }
  }
  writeFileSync(stopPath(run), '');
  await waitFor(() => readFileSync(join(run, 'evidence.jsonl'), 'utf8').includes('"stage":"server-stop"'));
  mark(run, 'cleanup', failures ? 'incomplete' : 'passed', { ownedProfiles: owned.length, failures,
    evidence: 'evidence.jsonl retained', server: 'owned child exited and discarded its memory store' });
  assert.equal(failures, 0);
}

try {
  if (command === 'launch' && !runName) await launch();
  else if (run && existsSync(join(run, 'target.json'))) {
    if (command === 'serve-local') await serve();
    else if (command === 'doctor') await doctor();
    else if (command === 'drive') await drive();
    else if (command === 'cleanup') await cleanup();
    else if (command === 'evidence') process.stdout.write(readFileSync(join(run, 'evidence.jsonl'), 'utf8'));
    else throw new Error('Unknown verification command');
    if (command !== 'serve-local' && command !== 'evidence') console.log(command + ' passed');
  } else throw new Error('Use an existing run for this command');
} catch {
  if (run && existsSync(join(run, 'target.json'))) mark(run, checkpoint, 'failed');
  console.error('Verification failed at ' + checkpoint + '. See the evidence for completed steps.');
  console.error('Usage: node scripts/verify-game.mjs ' + steps.join('|') + ' [run name]');
  process.exitCode = 1;
}
