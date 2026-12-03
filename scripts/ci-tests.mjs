import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const [fixture] = process.argv.slice(2);
const fixtures = new Map([
  ['--failure-fixture', 'fixtures/ci/assertion-failure.mjs'],
  ['--skip-fixture', 'fixtures/ci/skipped-case.mjs'],
]);

if (process.argv.length > 3 || (fixture && !fixtures.has(fixture))) {
  console.error('Expected no arguments, --failure-fixture, or --skip-fixture.');
  process.exit(2);
}

const port = Number(process.env.REDIS_TEST_PORT);
if (!fixture && (!Number.isInteger(port) || port < 1 || port > 65535)) {
  console.error('Set REDIS_TEST_PORT to the port of a disposable loopback Redis.');
  process.exit(2);
}

const args = ['--test', '--test-reporter=tap'];
if (fixture) args.push(fixtures.get(fixture));
const run = spawnSync(process.execPath, args, {
  encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 120_000,
});

const output = (run.stdout ?? '') + (run.stderr ?? '') + (run.error?.message ?? '');
mkdirSync('tmp', { recursive: true });
writeFileSync(fixture ? `tmp/ci${fixture}.tap` : 'tmp/ci-tests.tap', output);
process.stdout.write(output);

const count = (name) => Number(run.stdout?.match(new RegExp(`^# ${name} (\\d+)\\r?$`, 'm'))?.[1]);
const redisPassed = /^ok \d+ - real Redis serializes separate API instances, keeps TTL and enforces the server clock\r?$/m;
if (run.status !== 0 || run.error || !(count('tests') > 0) || count('skipped') !== 0 ||
    count('todo') !== 0 || count('cancelled') !== 0 || (!fixture && !redisPassed.test(run.stdout))) {
  console.error('Required test run failed, or a test did not execute.');
  process.exitCode = 1;
}
