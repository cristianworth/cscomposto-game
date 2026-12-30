import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import {
  ParityError,
  checkVersionParity,
  hasNoStoreDirective,
  parseArgs,
} from '../scripts/check-version-parity.mjs';

const VALID_SHA = '9b0e6ef05d44e92850807339dd9dd3687cc0a250';
const OTHER_SHA = 'ed74fd4f0b1867aee3285ae5d5bac09de7d8a406';
const CLI_PATH = fileURLToPath(new URL('../scripts/check-version-parity.mjs', import.meta.url));

async function withServer(handler, fn) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    return await fn(baseUrl);
  } finally {
    server.close();
    server.closeAllConnections?.();
    await once(server, 'close');
  }
}

test('hasNoStoreDirective matches exact directive case-insensitively and respects RFC 9111 quoted-strings', () => {
  assert.equal(hasNoStoreDirective('no-store'), true);
  assert.equal(hasNoStoreDirective('NO-STORE'), true);
  assert.equal(hasNoStoreDirective('private, no-store, max-age=0'), true);
  assert.equal(hasNoStoreDirective(' , , NO-STORE , '), true);
  assert.equal(hasNoStoreDirective('custom="foo\\\\", no-store'), true);
  assert.equal(hasNoStoreDirective('no-cache, must-revalidate'), false);
  assert.equal(hasNoStoreDirective('no-store-extra'), false);
  assert.equal(hasNoStoreDirective('foo=no-store'), false);
  assert.equal(hasNoStoreDirective('custom="keep, no-store, private"'), false);
  assert.equal(hasNoStoreDirective('custom="keep, \\"no-store\\""'), false);
  assert.equal(hasNoStoreDirective('custom="keep, no-store'), false);
  assert.equal(hasNoStoreDirective(''), false);
  assert.equal(hasNoStoreDirective(null), false);
});

test('checkVersionParity succeeds when status is 200, Cache-Control has no-store, and sha matches', async () => {
  await withServer((req, res) => {
    assert.equal(req.url, '/api/version');
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'private, NO-STORE',
    });
    res.end(JSON.stringify({ sha: VALID_SHA }));
  }, async (baseUrl) => {
    const result = await checkVersionParity({
      url: `${baseUrl}/api/version`,
      expectSha: VALID_SHA,
    });
    assert.equal(result.ok, true);
    assert.equal(result.sha, VALID_SHA);
    assert.equal(result.status, 200);
  });
});

test('checkVersionParity compares SHAs case-insensitively for uppercase and mixed-case hex', async () => {
  const upperSha = VALID_SHA.toUpperCase();
  const mixedSha = VALID_SHA
    .split('')
    .map((ch, index) => (index % 2 === 0 ? ch.toUpperCase() : ch.toLowerCase()))
    .join('');

  for (const [responseSha, expectedSha] of [
    [upperSha, VALID_SHA],
    [VALID_SHA, upperSha],
    [mixedSha, upperSha],
    [upperSha, mixedSha],
  ]) {
    await withServer((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({ sha: responseSha }));
    }, async (baseUrl) => {
      const result = await checkVersionParity({
        url: `${baseUrl}/api/version`,
        expectSha: expectedSha,
      });
      assert.equal(result.ok, true);
      assert.equal(result.sha, responseSha);
    });
  }

  await withServer((_req, res) => {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify({ sha: OTHER_SHA.toUpperCase() }));
  }, async (baseUrl) => {
    await assert.rejects(
      () => checkVersionParity({ url: `${baseUrl}/api/version`, expectSha: mixedSha }),
      (error) => error instanceof ParityError && error.code === 'sha_mismatch',
    );
  });
});

test('checkVersionParity fails on SHA mismatch', async () => {
  await withServer((_req, res) => {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify({ sha: OTHER_SHA }));
  }, async (baseUrl) => {
    await assert.rejects(
      () => checkVersionParity({ url: `${baseUrl}/api/version`, expectSha: VALID_SHA }),
      (error) => error instanceof ParityError && error.code === 'sha_mismatch',
    );
  });
});

test('checkVersionParity fails on invalid JSON, non-object payload, or malformed sha', async () => {
  const cases = [
    { body: '{not-json', code: 'invalid_json' },
    { body: 'null', code: 'invalid_payload' },
    { body: '[]', code: 'invalid_payload' },
    { body: JSON.stringify({}), code: 'invalid_sha' },
    { body: JSON.stringify({ sha: 'abc123' }), code: 'invalid_sha' },
    { body: JSON.stringify({ sha: 'z'.repeat(40) }), code: 'invalid_sha' },
  ];

  for (const { body, code } of cases) {
    await withServer((_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(body);
    }, async (baseUrl) => {
      await assert.rejects(
        () => checkVersionParity({ url: `${baseUrl}/api/version`, expectSha: VALID_SHA }),
        (error) => error instanceof ParityError && error.code === code,
      );
    });
  }
});

test('checkVersionParity fails when HTTP status is not 200', async () => {
  for (const status of [302, 404, 500, 503]) {
    await withServer((_req, res) => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...(status === 302 ? { Location: '/other' } : {}),
      });
      res.end(JSON.stringify({ sha: VALID_SHA }));
    }, async (baseUrl) => {
      await assert.rejects(
        () => checkVersionParity({ url: `${baseUrl}/api/version`, expectSha: VALID_SHA }),
        (error) => error instanceof ParityError && error.code === 'unexpected_status',
      );
    });
  }
});

test('checkVersionParity fails when Cache-Control is missing or lacks no-store', async () => {
  const headerCases = [
    undefined,
    'no-cache',
    'max-age=0, must-revalidate',
    'no-store-custom',
    'foo=no-store',
    'custom="keep, no-store, private"',
    'custom="keep, \\"no-store\\""',
    'custom="keep, no-store',
  ];

  for (const cacheControl of headerCases) {
    await withServer((_req, res) => {
      const headers = { 'Content-Type': 'application/json' };
      if (cacheControl !== undefined) headers['Cache-Control'] = cacheControl;
      res.writeHead(200, headers);
      res.end(JSON.stringify({ sha: VALID_SHA }));
    }, async (baseUrl) => {
      await assert.rejects(
        () => checkVersionParity({ url: `${baseUrl}/api/version`, expectSha: VALID_SHA }),
        (error) => error instanceof ParityError && error.code === 'missing_no_store',
      );
    });
  }

  await withServer((_req, res) => {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'custom="foo\\\\", no-store',
    });
    res.end(JSON.stringify({ sha: VALID_SHA }));
  }, async (baseUrl) => {
    const result = await checkVersionParity({ url: `${baseUrl}/api/version`, expectSha: VALID_SHA });
    assert.equal(result.ok, true);
  });
});

test('checkVersionParity fails on timeout and network error', async () => {
  await withServer((_req, res) => {
    setTimeout(() => {
      if (!res.writableEnded) {
        res.writeHead(200, { 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ sha: VALID_SHA }));
      }
    }, 300);
  }, async (baseUrl) => {
    await assert.rejects(
      () => checkVersionParity({ url: `${baseUrl}/api/version`, expectSha: VALID_SHA, timeoutMs: 40 }),
      (error) => error instanceof ParityError && error.code === 'timeout',
    );
  });

  const closedServer = http.createServer();
  closedServer.listen(0, '127.0.0.1');
  await once(closedServer, 'listening');
  const { port } = closedServer.address();
  closedServer.close();
  await once(closedServer, 'close');

  await assert.rejects(
    () => checkVersionParity({ url: `http://127.0.0.1:${port}/api/version`, expectSha: VALID_SHA }),
    (error) => error instanceof ParityError && error.code === 'network_error',
  );
});

test('checkVersionParity classifies stalled body read after headers as timeout, not network_error', async () => {
  await withServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.write('{"sha":"');
    const timer = setTimeout(() => {
      if (!res.writableEnded) {
        res.end(`${VALID_SHA}"}`);
      }
    }, 300);
    res.on('close', () => clearTimeout(timer));
  }, async (baseUrl) => {
    await assert.rejects(
      () => checkVersionParity({ url: `${baseUrl}/api/version`, expectSha: VALID_SHA, timeoutMs: 40 }),
      (error) => error instanceof ParityError && error.code === 'timeout',
    );

    const cliResult = await runCliProcess([
      '--url',
      `${baseUrl}/api/version`,
      '--expect-sha',
      VALID_SHA,
      '--timeout-ms',
      '40',
    ]);
    assert.equal(cliResult.status, 1);
    assert.match(cliResult.stderr, /\(timeout\)/);
    assert.doesNotMatch(cliResult.stderr, /network_error/);
  });
});

test('checkVersionParity classifies abrupt socket drop during body read as network_error', async () => {
  await withServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.write('{"sha":"');
    const timer = setTimeout(() => {
      res.socket?.destroy();
    }, 20);
    res.on('close', () => clearTimeout(timer));
  }, async (baseUrl) => {
    await assert.rejects(
      () => checkVersionParity({ url: `${baseUrl}/api/version`, expectSha: VALID_SHA, timeoutMs: 1000 }),
      (error) => error instanceof ParityError && error.code === 'network_error',
    );
  });
});

test('parseArgs validates flags and rejects invalid arguments', () => {
  const parsed = parseArgs(['--url', 'http://127.0.0.1:3000/api/version', '--expect-sha', VALID_SHA, '--timeout-ms=1500']);
  assert.equal(parsed.url, 'http://127.0.0.1:3000/api/version');
  assert.equal(parsed.expectSha, VALID_SHA);
  assert.equal(parsed.timeoutMs, 1500);

  for (const badArgs of [
    [],
    ['--url', 'ftp://127.0.0.1/api/version'],
    ['--url', 'http://127.0.0.1/api/version', '--expect-sha', 'short'],
    ['--url', 'http://127.0.0.1/api/version', '--timeout-ms', '0'],
    ['--url', 'http://127.0.0.1/api/version', '--timeout-ms', '-5'],
    ['--url', 'http://127.0.0.1/api/version', '--timeout-ms', '1.5'],
    ['--url', 'http://127.0.0.1/api/version', '--timeout-ms', '100ms'],
    ['--url', 'http://127.0.0.1/api/version', '--timeout-ms', '2147483648'],
    ['--url', 'http://127.0.0.1/api/version', '--timeout-ms', '4294967296'],
    ['--url', 'http://127.0.0.1/api/version', '--unknown'],
  ]) {
    assert.throws(() => parseArgs(badArgs), (error) => error instanceof ParityError);
  }
});

function runCliProcess(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

test('CLI entrypoint smoke test passes and fails with expected exit codes against local HTTP server', async () => {
  const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true }).trim();

  await withServer((req, res) => {
    if (req.url === '/ok') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ sha: headSha }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ sha: OTHER_SHA === headSha ? VALID_SHA : OTHER_SHA }));
  }, async (baseUrl) => {
    const passExplicit = await runCliProcess(['--url', `${baseUrl}/ok`, '--expect-sha', headSha]);
    assert.equal(passExplicit.status, 0);
    assert.match(passExplicit.stdout, /Version parity OK/);

    const passGitFallback = await runCliProcess(['--url', `${baseUrl}/ok`]);
    assert.equal(passGitFallback.status, 0);
    assert.match(passGitFallback.stdout, /Version parity OK/);

    const failMismatch = await runCliProcess(['--url', `${baseUrl}/mismatch`, '--expect-sha', headSha]);
    assert.notEqual(failMismatch.status, 0);
    assert.match(failMismatch.stderr, /sha_mismatch/);

    const failArgs = await runCliProcess(['--url']);
    assert.notEqual(failArgs.status, 0);
    assert.match(failArgs.stderr, /invalid_args/);
  });
});

test('CLI validates --timeout-ms range 1..2147483647 without TimeoutOverflowWarning and documents it in --help', async () => {
  let requestCount = 0;
  await withServer((_req, res) => {
    requestCount += 1;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ sha: VALID_SHA }));
  }, async (baseUrl) => {
    for (const badTimeout of ['2147483648', '4294967296']) {
      const failTimeout = await runCliProcess([
        '--url',
        `${baseUrl}/api/version`,
        '--expect-sha',
        VALID_SHA,
        '--timeout-ms',
        badTimeout,
      ]);
      assert.notEqual(failTimeout.status, 0);
      assert.match(failTimeout.stderr, /invalid_args/);
      assert.doesNotMatch(failTimeout.stderr, /network_error/);
      assert.doesNotMatch(failTimeout.stderr, /TimeoutOverflowWarning/);
    }
    assert.equal(requestCount, 0);

    const maxValid = await runCliProcess([
      '--url',
      `${baseUrl}/api/version`,
      '--expect-sha',
      VALID_SHA,
      '--timeout-ms',
      '2147483647',
    ]);
    assert.equal(maxValid.status, 0);
    assert.match(maxValid.stdout, /Version parity OK/);
    assert.doesNotMatch(maxValid.stderr, /TimeoutOverflowWarning/);
    assert.equal(requestCount, 1);
  });

  const helpResult = await runCliProcess(['--help']);
  assert.equal(helpResult.status, 0);
  assert.match(helpResult.stdout, /1\.\.2147483647/);
  assert.match(helpResult.stdout, /5000/);
});
