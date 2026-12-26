import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const SHA_PATTERN = /^[a-f0-9]{40}$/i;
const DEFAULT_TIMEOUT_MS = 5000;
const MAX_TIMEOUT_MS = 2_147_483_647;

export class ParityError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ParityError';
    this.code = code;
  }
}

export function isValidSha(value) {
  return typeof value === 'string' && SHA_PATTERN.test(value);
}

export function hasNoStoreDirective(cacheControl) {
  if (typeof cacheControl !== 'string' || !cacheControl.trim()) return false;

  let inQuotes = false;
  let escaped = false;
  let segmentStart = 0;

  const isNoStoreSegment = (segment) => segment.trim().toLowerCase() === 'no-store';

  for (let i = 0; i < cacheControl.length; i++) {
    const ch = cacheControl[i];
    if (inQuotes) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inQuotes = false;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      if (isNoStoreSegment(cacheControl.slice(segmentStart, i))) {
        return true;
      }
      segmentStart = i + 1;
    }
  }

  return !inQuotes && isNoStoreSegment(cacheControl.slice(segmentStart));
}

export function readGitHeadSha() {
  let output;
  try {
    output = execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }).trim();
  } catch (error) {
    throw new ParityError('git_sha_unavailable', `Failed to read local Git HEAD SHA: ${error.message}`);
  }
  if (!isValidSha(output)) {
    throw new ParityError('invalid_expected_sha', `Local Git HEAD did not return a valid 40-char hex SHA: ${output}`);
  }
  return output;
}

export function parseArgs(argv) {
  const options = {
    url: undefined,
    expectSha: undefined,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }

    const eqIndex = arg.indexOf('=');
    const flag = eqIndex === -1 ? arg : arg.slice(0, eqIndex);
    const nextValue = () => {
      if (eqIndex !== -1) return arg.slice(eqIndex + 1);
      if (i + 1 >= argv.length) {
        throw new ParityError('invalid_args', `Missing value for ${flag}.`);
      }
      i += 1;
      return argv[i];
    };

    if (flag === '--url') {
      options.url = nextValue();
    } else if (flag === '--expect-sha') {
      options.expectSha = nextValue();
    } else if (flag === '--timeout-ms') {
      const raw = nextValue();
      const trimmed = raw.trim();
      const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
      if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_TIMEOUT_MS) {
        throw new ParityError(
          'invalid_args',
          `Invalid --timeout-ms value "${raw}": expected an integer between 1 and ${MAX_TIMEOUT_MS}.`,
        );
      }
      options.timeoutMs = parsed;
    } else {
      throw new ParityError('invalid_args', `Unknown or unexpected argument "${arg}".`);
    }
  }

  if (options.help) return options;

  if (!options.url) {
    throw new ParityError('invalid_args', 'Missing required --url argument.');
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(options.url);
  } catch {
    throw new ParityError('invalid_args', `Invalid --url value "${options.url}".`);
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new ParityError('invalid_args', `Unsupported URL protocol "${parsedUrl.protocol}". Expected http: or https:.`);
  }

  if (options.expectSha !== undefined && !isValidSha(options.expectSha)) {
    throw new ParityError(
      'invalid_expected_sha',
      `Invalid --expect-sha value "${options.expectSha}": expected 40 hexadecimal characters.`,
    );
  }

  return options;
}

export async function checkVersionParity({
  url,
  expectSha,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = fetch,
  readLocalSha = readGitHeadSha,
} = {}) {
  if (!url) {
    throw new ParityError('invalid_args', 'Target URL is required.');
  }
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new ParityError('invalid_args', `Invalid URL "${url}".`);
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new ParityError('invalid_args', `Unsupported URL protocol "${parsedUrl.protocol}".`);
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new ParityError(
      'invalid_args',
      `Invalid timeoutMs "${timeoutMs}": expected an integer between 1 and ${MAX_TIMEOUT_MS}.`,
    );
  }

  const expectedSha = expectSha === undefined ? readLocalSha() : expectSha;
  if (!isValidSha(expectedSha)) {
    throw new ParityError(
      'invalid_expected_sha',
      `Invalid expected SHA "${expectedSha}": expected 40 hexadecimal characters.`,
    );
  }

  const controller = new AbortController();
  let timedOut = false;
  const timeoutReason = new ParityError(
    'timeout',
    `Request to ${parsedUrl.href} timed out after ${timeoutMs}ms.`,
  );
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(timeoutReason);
  }, timeoutMs);

  const isTimeoutFailure = (error) => (
    timedOut
    || (controller.signal.aborted && controller.signal.reason === timeoutReason)
    || error === timeoutReason
    || error?.cause === timeoutReason
    || error?.name === 'TimeoutError'
    || error?.name === 'AbortError'
    || error?.cause?.name === 'TimeoutError'
    || error?.cause?.name === 'AbortError'
  );

  let cacheControl;
  let rawBody;
  let response;
  try {
    try {
      response = await fetchImpl(parsedUrl.href, {
        method: 'GET',
        redirect: 'manual',
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
    } catch (error) {
      if (isTimeoutFailure(error)) {
        throw timeoutReason;
      }
      throw new ParityError('network_error', `Network error requesting ${parsedUrl.href}: ${error?.message ?? error}`);
    }

    if (response.status !== 200) {
      void response.body?.cancel?.().catch(() => {});
      throw new ParityError('unexpected_status', `Expected HTTP 200 from ${parsedUrl.href}, received ${response.status}.`);
    }

    cacheControl = response.headers.get('cache-control');
    if (!hasNoStoreDirective(cacheControl)) {
      void response.body?.cancel?.().catch(() => {});
      throw new ParityError(
        'missing_no_store',
        `Expected Cache-Control header with "no-store" directive, received ${cacheControl ? `"${cacheControl}"` : '<missing>'}.`,
      );
    }

    try {
      rawBody = await response.text();
    } catch (error) {
      if (isTimeoutFailure(error)) {
        throw timeoutReason;
      }
      throw new ParityError('network_error', `Failed to read response body from ${parsedUrl.href}: ${error?.message ?? error}`);
    }
  } finally {
    clearTimeout(timer);
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    throw new ParityError('invalid_json', `Response body from ${parsedUrl.href} is not valid JSON.`);
  }

  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ParityError('invalid_payload', `Expected JSON object payload from ${parsedUrl.href}.`);
  }

  if (!isValidSha(payload.sha)) {
    throw new ParityError(
      'invalid_sha',
      `Invalid or missing "sha" field in response payload: expected 40 hexadecimal characters.`,
    );
  }

  if (payload.sha.toLowerCase() !== expectedSha.toLowerCase()) {
    throw new ParityError(
      'sha_mismatch',
      `SHA mismatch: expected ${expectedSha}, received ${payload.sha}.`,
    );
  }

  return {
    ok: true,
    url: parsedUrl.href,
    sha: payload.sha,
    status: response.status,
    cacheControl,
  };
}

function printUsage() {
  console.log(
    [
      'Usage: node scripts/check-version-parity.mjs --url <endpoint-url> [--expect-sha <40-hex-sha>] [--timeout-ms <ms>]',
      '',
      'Options:',
      '  --url <endpoint-url>         Target /api/version endpoint URL (http: or https:)',
      '  --expect-sha <40-hex-sha>    Expected 40-char commit SHA (defaults to local git rev-parse HEAD)',
      `  --timeout-ms <ms>            Request timeout in milliseconds (integer 1..${MAX_TIMEOUT_MS}, default: ${DEFAULT_TIMEOUT_MS})`,
      '  -h, --help                   Show this help message',
    ].join('\n'),
  );
}

export async function runCli(argv = process.argv.slice(2)) {
  try {
    const options = parseArgs(argv);
    if (options.help) {
      printUsage();
      return 0;
    }
    const result = await checkVersionParity(options);
    console.log(
      `Version parity OK: ${result.sha} matches ${result.url} (HTTP ${result.status}, Cache-Control: ${result.cacheControl}).`,
    );
    return 0;
  } catch (error) {
    const label = error instanceof ParityError ? error.code : 'unexpected_error';
    console.error(`Version parity check failed (${label}): ${error?.message ?? error}`);
    return error instanceof ParityError && error.code === 'invalid_args' ? 2 : 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runCli();
}
