import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { assess } from '../scripts/orca-doctor.mjs';

test('doctor distinguishes a ready route, an absent model, inaccessible requirements and failed return', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'cscomposto-doctor-'));
  try {
    const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init');
    git('-c', 'user.name=Doctor Fixture', '-c', 'user.email=fixture@example.invalid', '-c',
      'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'fixture');
    const sha = git('rev-parse', 'HEAD');
    const body = 'Synthetic requirements with acceptance and allowed actions.\n';
    const path = join(cwd, '.git', 'requirements.txt');
    writeFileSync(path, body);
    const observation = { status: 'pass', source: 'synthetic fixture', observedAt: '2026-11-29T23:00:00Z' };
    const input = {
      target: { agent: 'codex', model: 'synthetic', effort: 'medium' },
      checkout: cwd, base: sha, head: sha, requirements: { path, sha256: createHash('sha256').update(body).digest('hex') },
      reviewBot: 'Review',
      evidence: Object.fromEntries(['catalog', 'eligibility', 'quota', 'inference', 'approval', 'requirements', 'return']
        .map((key) => [key, { ...observation }])),
    };
    const probes = {
      agents: () => [{ id: 'codex' }],
      bots: () => [{ name: 'Review' }],
      plan: () => ({ action: 'select-worker', selected: { key: 'codex/synthetic/medium' } }),
    };
    assert.equal(assess(input, probes).status, 'ready');
    const absent = structuredClone(input);
    absent.evidence.catalog.status = 'fail';
    const routeWithAlternative = { ...probes, plan: () => ({
      action: 'select-worker', selected: { key: 'codex/alternative/medium' },
    }) };
    assert.deepEqual(assess(absent, routeWithAlternative).checks.filter(({ status }) => status === 'fail')
      .map(({ code }) => code), ['model-or-effort-absent', 'exact-target-not-selected']);
    const inaccessible = structuredClone(input);
    inaccessible.requirements.path += '.missing';
    assert.equal(assess(inaccessible, probes).checks.find(({ check }) => check === 'requirements').code, 'requirements-unreadable');
    const failedReturn = structuredClone(input);
    failedReturn.evidence.return.status = 'fail';
    assert.equal(assess(failedReturn, probes).checks.find(({ check }) => check === 'return').code, 'review-reply-unavailable');
    delete failedReturn.evidence.return;
    assert.equal(assess(failedReturn, probes).status, 'unconfirmed');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
