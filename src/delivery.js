import { formatDigestText } from './format.js';
import { renderPdfBuffer } from './pdf.js';
import { invariant, normalizeDigest } from './validation.js';
import { encodeBase64FileUri } from './onebot.js';

export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024;
export const DEFAULT_MAX_ATTEMPTS = 3;
export const DEFAULT_RETRY_DELAY_MS = 200;
const RETRYABLE_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

/** A structured OneBot transport, protocol, or response failure. */
export class DeliveryError extends Error {
  constructor(code, message, { action, cause, details } = {}) {
    super(message, { cause });
    this.name = 'DeliveryError';
    this.code = code;
    if (action) this.action = action;
    if (details !== undefined) this.details = details;
  }
}

function positiveInteger(value, fallback, name, maximum = Number.MAX_SAFE_INTEGER) {
  const actual = value ?? fallback;
  invariant(Number.isSafeInteger(actual) && actual > 0 && actual <= maximum, `${name} must be a positive safe integer no greater than ${maximum}`);
  return actual;
}

function nonNegativeInteger(value, fallback, name, maximum = Number.MAX_SAFE_INTEGER) {
  const actual = value ?? fallback;
  invariant(Number.isSafeInteger(actual) && actual >= 0 && actual <= maximum, `${name} must be a non-negative safe integer no greater than ${maximum}`);
  return actual;
}

function endpointUrl(endpoint, { allowRemote = false } = {}) {
  invariant(typeof allowRemote === 'boolean', 'allowRemote must be a boolean');
  invariant(typeof endpoint === 'string' && endpoint.trim(), 'endpoint must be a non-empty HTTP(S) URL');
  let url;
  try { url = new URL(endpoint); } catch { throw new TypeError('endpoint must be a valid URL'); }
  const hostname = url.hostname.toLowerCase();
  const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
  invariant(['http:', 'https:'].includes(url.protocol), 'endpoint must use HTTP or HTTPS');
  invariant(allowRemote || (loopback && url.protocol === 'http:'), 'remote and HTTPS endpoints require explicit allowRemote: true; loopback defaults to plain HTTP only');
  invariant(!url.username && !url.password, 'endpoint must not contain credentials; use the token option');
  invariant(!url.search && !url.hash, 'endpoint must not contain a query or fragment');
  return url;
}

function buildRequest(url, action, params, token, timeoutMs, signal) {
  const headers = { accept: 'application/json', 'content-type': 'application/json' };
  if (token !== undefined) {
    invariant(typeof token === 'string' && token.length > 0, 'token must be a non-empty string when provided');
    headers.authorization = `Bearer ${token}`;
  }
  const body = JSON.stringify(params);
  return {
    input: new URL(`${url.pathname.replace(/\/$/, '')}/${action}`, url),
    init: { method: 'POST', headers, body, redirect: 'error', signal },
    body,
  };
}

async function responseBuffer(response, maxBytes, signal) {
  if (!response || typeof response.arrayBuffer !== 'function') throw new DeliveryError('TRANSPORT_INVALID_RESPONSE', 'transport must return a Fetch-compatible Response');
  const length = response.headers?.get?.('content-length');
  if (length !== null && length !== undefined && /^\d+$/.test(length) && Number(length) > maxBytes) {
    throw new DeliveryError('RESPONSE_TOO_LARGE', `OneBot response exceeds ${maxBytes} bytes`, { details: { maxBytes, contentLength: Number(length) } });
  }
  const chunks = [];
  let actualBytes = 0;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const cancel = () => { reader.cancel(signal?.reason).catch(() => {}); };
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        actualBytes += chunk.byteLength;
        if (actualBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new DeliveryError('RESPONSE_TOO_LARGE', `OneBot response exceeds ${maxBytes} bytes`, { details: { maxBytes, actualBytes } });
        }
        chunks.push(chunk);
      }
    } finally {
      signal?.removeEventListener('abort', cancel);
      reader.releaseLock();
    }
  } else {
    const buffer = Buffer.from(await response.arrayBuffer());
    actualBytes = buffer.byteLength;
    if (actualBytes > maxBytes) throw new DeliveryError('RESPONSE_TOO_LARGE', `OneBot response exceeds ${maxBytes} bytes`, { details: { maxBytes, actualBytes } });
    chunks.push(buffer);
  }
  return Buffer.concat(chunks, actualBytes);
}

function parseRetryAfter(value) {
  if (value === null || value === undefined) return undefined;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

async function parseResponse(response, action, maxBytes, signal) {
  const buffer = await responseBuffer(response, maxBytes, signal);
  let payload;
  let jsonError;
  try { payload = JSON.parse(buffer.toString('utf8')); } catch (cause) { jsonError = cause; }
  if (!response.ok) {
    const details = {
      status: response.status,
      retcode: payload?.retcode,
      message: payload?.message ?? payload?.msg ?? payload?.wording,
    };
    const retryAfterMs = parseRetryAfter(response.headers?.get?.('retry-after'));
    if (retryAfterMs !== undefined) details.retryAfterMs = retryAfterMs;
    throw new DeliveryError('HTTP_ERROR', `OneBot HTTP request failed with status ${response.status}`, { action, cause: jsonError, details });
  }
  if (jsonError) {
    throw new DeliveryError('INVALID_JSON', 'OneBot returned invalid JSON', { action, cause: jsonError });
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new DeliveryError('INVALID_ONEBOT_RESPONSE', 'OneBot response must be a JSON object', { action });
  }
  if (!Object.hasOwn(payload, 'retcode') || !Number.isSafeInteger(payload.retcode)) {
    throw new DeliveryError('INVALID_RETCODE', 'OneBot response must contain an integer retcode', { action, details: { retcode: payload.retcode } });
  }
  if (payload.retcode !== 0 || (Object.hasOwn(payload, 'status') && !['ok', 'async'].includes(payload.status))) {
    throw new DeliveryError('ONEBOT_ERROR', `OneBot action ${action} failed: ${payload.message ?? payload.msg ?? payload.wording ?? `retcode ${payload.retcode}`}`, { action, details: { retcode: Number(payload.retcode), status: payload.status, message: payload.message ?? payload.msg ?? payload.wording, data: payload.data } });
  }
  if (payload.status === 'async') {
    throw new DeliveryError('ONEBOT_ASYNC_PENDING', `OneBot action ${action} was accepted asynchronously; delivery is not confirmed`, { action, details: { retcode: 0, status: payload.status, data: payload.data } });
  }
  if (!Object.hasOwn(payload, 'data') || payload.data === null || payload.data === undefined) {
    throw new DeliveryError('INVALID_ONEBOT_DATA', `OneBot action ${action} succeeded without the required non-null result data`, { action, details: { retcode: 0, status: payload.status, data: payload.data } });
  }
  return payload;
}

function targetOptions({ groupId, userId }) {
  invariant((groupId === undefined) !== (userId === undefined), 'provide exactly one of groupId or userId');
  if (groupId !== undefined) {
    invariant((typeof groupId === 'string' && /^\d+$/.test(groupId)) || (typeof groupId === 'number' && Number.isSafeInteger(groupId) && groupId > 0), 'groupId must be a positive integer or decimal string');
    return { kind: 'group', id: groupId };
  }
  invariant((typeof userId === 'string' && /^\d+$/.test(userId)) || (typeof userId === 'number' && Number.isSafeInteger(userId) && userId > 0), 'userId must be a positive integer or decimal string');
  return { kind: 'private', id: userId };
}

function retryable(error) {
  return ['TIMEOUT', 'TRANSPORT_ERROR'].includes(error.code)
    || (error.code === 'HTTP_ERROR' && RETRYABLE_HTTP_STATUSES.has(error.details?.status));
}

function waitForRetry(delay, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  if (delay === 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', aborted); resolve(); };
    const aborted = () => { clearTimeout(timer); signal.removeEventListener('abort', aborted); reject(signal.reason); };
    const timer = setTimeout(finish, Math.min(delay, 300_000));
    signal.addEventListener('abort', aborted, { once: true });
  });
}

async function requestWithRetry({ url, action, params, token, timeout, transport, responseLimit, maxAttempts, retryDelay }) {
  const controller = new AbortController();
  let attempts = 0;
  let timer;
  let rejectTimeout;
  const timeoutFailure = new Promise((_, reject) => { rejectTimeout = reject; });
  timer = setTimeout(() => {
    const error = new DeliveryError('TIMEOUT', `OneBot request timed out after ${timeout} ms`, {
      action,
      details: { timeoutMs: timeout, attempts, maxAttempts },
    });
    controller.abort(error);
    rejectTimeout(error);
  }, timeout);
  try {
    while (attempts < maxAttempts) {
      attempts += 1;
      const request = buildRequest(url, action, params, token, timeout, controller.signal);
      const pending = (async () => {
        try {
          const response = transport === defaultTransport
            ? await globalThis.fetch(request.input, request.init)
            : await transport({
              url: request.input.href,
              action,
              params,
              headers: request.init.headers,
              body: request.body,
              timeoutMs: timeout,
              signal: controller.signal,
              attempt: attempts,
              maxAttempts,
            }, request.init);
          return await parseResponse(response, action, responseLimit, controller.signal);
        } catch (cause) {
          if (cause instanceof DeliveryError) throw cause;
          const timedOut = cause?.name === 'TimeoutError' || cause?.name === 'AbortError' || cause?.code === 'ABORT_ERR';
          throw new DeliveryError(timedOut ? 'TIMEOUT' : 'TRANSPORT_ERROR', timedOut ? `OneBot request timed out after ${timeout} ms` : `OneBot transport failed: ${cause?.message ?? String(cause)}`, { action, cause, details: { timeoutMs: timeout } });
        }
      })();
      pending.catch(() => {});
      try {
        const payload = await Promise.race([pending, timeoutFailure]);
        return { payload, attempts };
      } catch (cause) {
        const error = cause instanceof DeliveryError
          ? cause
          : new DeliveryError('TRANSPORT_ERROR', `OneBot transport failed: ${cause?.message ?? String(cause)}`, { action, cause });
        error.details = { ...error.details, attempts, maxAttempts };
        if (attempts >= maxAttempts || !retryable(error) || controller.signal.aborted) throw error;
        const backoff = retryDelay * 2 ** (attempts - 1);
        await waitForRetry(Math.max(backoff, error.details.retryAfterMs ?? 0), controller.signal);
      }
    }
  } finally {
    clearTimeout(timer);
  }
  throw new DeliveryError('TRANSPORT_ERROR', 'OneBot request ended without an attempt', { action });
}

/**
 * Deliver a digest through a OneBot HTTP endpoint (loopback-only unless allowRemote is true).
 * Resolves only after a successful OneBot response; all failures reject with DeliveryError.
 * A custom transport receives ({ url, action, params, headers, body, timeoutMs, signal }).
 * @param {import('../types/index.d.ts').Digest} digest
 * @param {import('../types/index.d.ts').DeliveryOptions} options
 * @returns {Promise<import('../types/index.d.ts').DeliveryResult>}
 */
export async function deliverDigest(digest, {
  mode,
  endpoint,
  allowRemote = false,
  token,
  groupId,
  userId,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  transport = defaultTransport,
  pdf,
  filename,
  fontPath,
  maxChars,
  maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
} = {}) {
  const normalized = normalizeDigest(digest);
  invariant(mode === 'text' || mode === 'pdf', "mode must be 'text' or 'pdf'");
  const url = endpointUrl(endpoint, { allowRemote });
  const target = targetOptions({ groupId, userId });
  const timeout = positiveInteger(timeoutMs, DEFAULT_TIMEOUT_MS, 'timeoutMs', 300_000);
  const responseLimit = positiveInteger(maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES, 'maxResponseBytes', 1024 * 1024);
  const attempts = positiveInteger(maxAttempts, DEFAULT_MAX_ATTEMPTS, 'maxAttempts', 10);
  const retryDelay = nonNegativeInteger(retryDelayMs, DEFAULT_RETRY_DELAY_MS, 'retryDelayMs', 30_000);
  invariant(typeof transport === 'function', 'transport must be a Fetch-compatible function');
  if (pdf !== undefined) {
    invariant(mode === 'pdf', 'pdf option is only valid in pdf mode');
    invariant(Buffer.isBuffer(pdf) && pdf.length >= 5 && pdf.subarray(0, 5).toString() === '%PDF-', 'pdf must be a Buffer containing a PDF document when provided');
  }
  invariant(filename === undefined || (typeof filename === 'string' && validFilename(filename)), 'filename must be a non-empty .pdf basename without path separators or control characters');

  let action;
  let params;
  if (mode === 'text') {
    action = target.kind === 'group' ? 'send_group_msg' : 'send_private_msg';
    params = target.kind === 'group'
      ? { group_id: target.id, message: formatDigestText(normalized, { maxChars }) }
      : { user_id: target.id, message: formatDigestText(normalized, { maxChars }) };
  } else {
    action = target.kind === 'group' ? 'upload_group_file' : 'upload_private_file';
    const buffer = pdf ?? await renderPdfBuffer(normalized, { fontPath });
    const name = filename ?? `${safeBaseName(normalized.title)}-${dateStamp(normalized.generatedAt)}.pdf`;
    const file = encodeBase64FileUri(buffer);
    params = target.kind === 'group'
      ? { group_id: target.id, file, name }
      : { user_id: target.id, file, name };
  }

  const { payload, attempts: completedAttempts } = await requestWithRetry({ url, action, params, token, timeout, transport, responseLimit, maxAttempts: attempts, retryDelay });
  return { ok: true, mode, action, target: target.kind, ...(target.kind === 'group' ? { groupId: target.id } : { userId: target.id }), ...(mode === 'pdf' ? { filename: params.name } : {}), retcode: payload.retcode, data: payload.data, attempts: completedAttempts, confirmation: 'confirmed' };
}

function validFilename(value) {
  return Boolean(value.trim()) && !/[/\\\u0000-\u001f\u007f]/.test(value) && value.toLowerCase().endsWith('.pdf') && !['.', '..'].includes(value);
}
function safeBaseName(title) {
  return (title.trim().replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, '_').replace(/\s+/g, ' ').slice(0, 80) || 'digest');
}
function dateStamp(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? 'digest' : date.toISOString().slice(0, 10);
}

function defaultTransport(url, init) { return globalThis.fetch(url, init); }
