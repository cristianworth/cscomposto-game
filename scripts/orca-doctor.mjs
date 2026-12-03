import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';

function invoke(binary, args, cwd) {
  const result = spawnSync(binary, args, {
    cwd, encoding: 'utf8', timeout: 15_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
  });
  if (result.status !== 0) throw new Error('Read-only command failed');
  return result.stdout.trim();
}

function cli(...args) {
  return JSON.parse(invoke(process.env.ORCA_CLI_COMMAND || 'orca', [...args, '--environment', 'local', '--json']));
}

function git(checkout, ...args) {
  return invoke('git', args, checkout);
}

const record = (row) => typeof row?.source === 'string' && row.source.trim() &&
  Number.isFinite(Date.parse(row.observedAt));

export function assess(input, probes = {}) {
  const checks = [];
  const add = (check, status, code) => checks.push({ check, status, code });
  const gate = (check, row, good, bad) => {
    if (!record(row) || !['pass', 'fail'].includes(row.status)) add(check, 'unknown', 'evidence-required');
    else add(check, row.status, row.status === 'pass' ? good : bad);
  };
  const { target, evidence = {} } = input;

  try {
    const agents = (probes.agents ?? (() => cli('agent', 'installed').result.agents))();
    const found = agents.some(({ id }) => id === target.agent);
    add('agent', found ? 'pass' : 'fail', found ? 'agent-installed' : 'agent-absent');
  } catch {
    add('agent', 'unknown', 'agent-discovery-unavailable');
  }
  gate('catalog', evidence.catalog, 'model-and-effort-listed', 'model-or-effort-absent');
  gate('eligibilityAndCost', evidence.eligibility, 'covered-and-eligible', 'eligibility-or-cost-blocked');
  gate('quota', evidence.quota, 'quota-observed', 'quota-unavailable');
  gate('inference', evidence.inference, 'inference-observed', 'inference-failed');
  gate('approvalAndTrust', evidence.approval, 'approved-readable-scope', 'approval-or-trust-blocked');

  try {
    const checkout = realpathSync(input.checkout);
    const fullSha = /^[a-f0-9]{40}$/;
    if (realpathSync(git(checkout, 'rev-parse', '--show-toplevel')) !== checkout ||
        !fullSha.test(input.base) || !fullSha.test(input.head) ||
        git(checkout, 'rev-parse', 'HEAD') !== input.head ||
        git(checkout, 'status', '--porcelain') !== '') throw new Error('Unexpected checkout identity');
    for (const sha of [input.base, input.head]) git(checkout, 'cat-file', '-e', sha + '^{commit}');
    git(checkout, 'merge-base', '--is-ancestor', input.base, input.head);
    git(checkout, 'diff', '--name-only', input.base, input.head);
    add('checkout', 'pass', 'clean-exact-target-and-diff-readable');
  } catch {
    add('checkout', 'fail', 'checkout-or-target-unreadable');
  }

  try {
    const original = readFileSync(input.requirements.path, 'utf8');
    if (!original.trim()) throw new Error('Empty requirements');
    const digest = createHash('sha256').update(original).digest('hex');
    if (digest !== input.requirements.sha256) add('requirements', 'fail', 'requirements-digest-mismatch');
    else gate('requirements', evidence.requirements, 'original-complete-and-readable', 'requirements-incomplete-or-inaccessible');
  } catch {
    add('requirements', 'fail', 'requirements-unreadable');
  }

  try {
    const route = (probes.plan ?? (() => JSON.parse(invoke(process.execPath, [
      resolve(input.routingScript), 'plan', resolve(input.routingInput),
    ]))))();
    const key = [target.agent, target.model, target.effort].join('/');
    const exact = route.action === 'select-worker' && route.selected?.key === key;
    add('routing', exact ? 'pass' : 'fail', exact ? 'exact-target-selected' : 'exact-target-not-selected');
  } catch {
    add('routing', 'unknown', 'canonical-plan-unavailable');
  }

  try {
    const bots = (probes.bots ?? (() => cli('bot', 'list').result.bots))();
    if (!bots.some(({ name }) => name?.toLowerCase() === input.reviewBot.toLowerCase())) {
      add('return', 'fail', 'review-destination-absent');
    } else {
      gate('return', evidence.return, 'review-reply-observed', 'review-reply-unavailable');
    }
  } catch {
    add('return', 'unknown', 'review-destination-unconfirmed');
  }

  const status = checks.some(({ status }) => status === 'fail') ? 'blocked'
    : checks.some(({ status }) => status === 'unknown') ? 'unconfirmed' : 'ready';
  return { status, checks };
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 3) throw new Error('Expected one input path');
    const result = assess(JSON.parse(readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, '')));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = { ready: 0, blocked: 1, unconfirmed: 2 }[result.status];
  } catch {
    console.error('Usage: node scripts/orca-doctor.mjs <readable-input.json>');
    process.exitCode = 2;
  }
}
