import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { deliverDigest, DeliveryError } from '../src/index.js';
import { decodeBase64FileUri } from '../src/onebot.js';
import { digest, emptySummaryDigest } from './helpers.js';

const success = (data = { message_id: 42 }) => new Response(JSON.stringify({ status: 'ok', retcode: 0, data }), { status: 200, headers: { 'content-type': 'application/json' } });
const base = { endpoint: 'http://127.0.0.1:3000/', timeoutMs: 1000 };

function capture(response = success()) {
  const calls = [];
  return { calls, transport: (request, init) => { calls.push({ request, init }); return response; } };
}

for (const [kind, idKey, idValue, action] of [
  ['group', 'group_id', 12345, 'send_group_msg'],
  ['private', 'user_id', '67890', 'send_private_msg'],
]) {
  test(`text delivery uses ${action} and Bearer token without real network`, async () => {
    const { calls, transport } = capture();
    const result = await deliverDigest(digest, { ...base, mode: 'text', token: 'secret', [kind === 'group' ? 'groupId' : 'userId']: idValue, transport });
    assert.equal(result.ok, true);
    assert.equal(result.action, action);
    assert.equal(result.retcode, 0);
    assert.deepEqual(result.data, { message_id: 42 });
    assert.equal(calls.length, 1);
    const { request, init } = calls[0];
    assert.equal(request.url, `http://127.0.0.1:3000/${action}`);
    assert.equal(request.action, action);
    assert.equal(request.params[idKey], idValue);
    assert.match(request.params.message, /开源智能体生态每日摘要/);
    assert.equal(request.headers.authorization, 'Bearer secret');
    assert.equal(init.method, 'POST');
    assert.equal(JSON.parse(request.body).message, request.params.message);
  });
}

for (const [kind, idKey, idValue, action] of [
  ['group', 'group_id', 12345, 'upload_group_file'],
  ['private', 'user_id', '67890', 'upload_private_file'],
]) {
  test(`pdf delivery automatically renders and uses ${action}`, async () => {
    const { calls, transport } = capture(success({ file_id: 'file-1' }));
    const result = await deliverDigest(emptySummaryDigest, { ...base, mode: 'pdf', token: 'secret', [kind === 'group' ? 'groupId' : 'userId']: idValue, transport });
    assert.equal(result.action, action);
    assert.equal(result.filename, '空摘要测试-2026-12-05.pdf');
    const request = calls[0].request;
    assert.equal(request.params[idKey], idValue);
    assert.equal(request.params.name, result.filename);
    assert.match(request.params.file, /^base64:\/\//);
    const pdf = decodeBase64FileUri(request.params.file);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    assert.ok(pdf.length > 1000);
    assert.equal(request.headers.authorization, 'Bearer secret');
  });
}

test('pdf delivery accepts a prebuilt Buffer and custom filename without rendering', async () => {
  const { calls, transport } = capture();
  const pdf = Buffer.from('%PDF-injected');
  const result = await deliverDigest(digest, { ...base, mode: 'pdf', groupId: 1, pdf, filename: 'custom.pdf', fontPath: '/does/not/exist', transport });
  assert.equal(result.filename, 'custom.pdf');
  assert.equal(calls[0].request.params.file, `base64://${pdf.toString('base64')}`);
});

test('text delivery honors maxChars and loopback base paths', async () => {
  const { calls, transport } = capture();
  const result = await deliverDigest(digest, { ...base, endpoint: 'http://localhost:3000/onebot/', mode: 'text', groupId: 1, maxChars: 10, transport });
  assert.equal(result.confirmation, 'confirmed');
  assert.equal(calls[0].request.url, 'http://localhost:3000/onebot/send_group_msg');
  assert.equal(Array.from(calls[0].request.params.message).length, 10);
});

test('omits authorization when token is not configured', async () => {
  const { calls, transport } = capture();
  await deliverDigest(digest, { ...base, mode: 'text', groupId: 1, transport });
  assert.equal(calls[0].request.headers.authorization, undefined);
});

test('rejects unsafe endpoints, ambiguous targets, and malformed options before transport', async () => {
  const { calls, transport } = capture();
  const cases = [
    { ...base, endpoint: 'https://127.0.0.1/', mode: 'text', groupId: 1 },
    { ...base, endpoint: 'http://example.com/', mode: 'text', groupId: 1 },
    { ...base, mode: 'text' },
    { ...base, mode: 'text', groupId: 1, userId: 2 },
    { ...base, mode: 'text', groupId: 'not-a-number' },
    { ...base, mode: 'other', groupId: 1 },
    { ...base, mode: 'text', groupId: 1, token: '' },
    { ...base, mode: 'text', groupId: 1, timeoutMs: 0 },
    { ...base, mode: 'pdf', groupId: 1, pdf: Buffer.from('x') },
    { ...base, mode: 'pdf', groupId: 1, filename: '../escape.pdf' },
  ];
  for (const options of cases) await assert.rejects(deliverDigest(digest, { ...options, transport }));
  await assert.rejects(deliverDigest({ ...digest, items: [] }, { ...base, mode: 'text', groupId: 1, transport }), /items/);
  assert.equal(calls.length, 0);
});

test('remote HTTP(S) requires allowRemote while explicit opt-in preserves protocol and target', async () => {
  const calls = [];
  const transport = (request) => {
    calls.push(request);
    return success({ message_id: 42 });
  };
  const base = { mode: 'text', groupId: 42, transport };

  for (const endpoint of ['http://onebot.example.com', 'https://onebot.example.com', 'https://127.0.0.1:3000']) {
    await assert.rejects(
      deliverDigest(digest, { ...base, endpoint }),
      /remote and HTTPS endpoints require explicit allowRemote: true/,
    );
  }
  assert.equal(calls.length, 0, 'default policy rejects remote HTTP(S) before transport');

  for (const endpoint of ['http://onebot.example.com/base', 'https://onebot.example.com', 'https://127.0.0.1:3000']) {
    const result = await deliverDigest(digest, { ...base, endpoint, allowRemote: true });
    assert.equal(result.ok, true);
  }
  assert.deepEqual(calls.map(({ url }) => url), [
    'http://onebot.example.com/base/send_group_msg',
    'https://onebot.example.com/send_group_msg',
    'https://127.0.0.1:3000/send_group_msg',
  ]);

  await assert.rejects(
    deliverDigest(digest, { ...base, endpoint: 'http://127.0.0.1:3000', allowRemote: 'true' }),
    /allowRemote must be a boolean/,
  );
  await assert.rejects(
    deliverDigest(digest, { ...base, endpoint: 'https://user:secret@onebot.example.com', allowRemote: true }),
    /endpoint must not contain credentials/,
  );
  await assert.rejects(
    deliverDigest(digest, { ...base, endpoint: 'https://onebot.example.com?token=secret', allowRemote: true }),
    /endpoint must not contain a query or fragment/,
  );
  await assert.rejects(
    deliverDigest(digest, { ...base, endpoint: 'https://onebot.example.com#secret', allowRemote: true }),
    /endpoint must not contain a query or fragment/,
  );
  await assert.rejects(
    deliverDigest(digest, { ...base, endpoint: 'file:///tmp/onebot', allowRemote: true }),
    /endpoint must use HTTP or HTTPS/,
  );
  assert.equal(calls.length, 3, 'invalid opt-in requests never reach transport');
});

test('rejects invalid JSON, non-object JSON, missing retcode, non-zero retcode, and HTTP errors', async () => {
  const cases = [
    [new Response('not json'), 'INVALID_JSON'],
    [new Response('[]'), 'INVALID_ONEBOT_RESPONSE'],
    [new Response('{"status":"ok"}'), 'INVALID_RETCODE'],
    [new Response('{"status":"failed","retcode":100,"message":"bad token"}'), 'ONEBOT_ERROR'],
    [new Response('{"status":"ok","retcode":"0","data":{}}'), 'INVALID_RETCODE'],
    [new Response('{"status":"ok","retcode":1}'), 'ONEBOT_ERROR'],
    [new Response('{"status":"ok","retcode":0}', { status: 500 }), 'HTTP_ERROR'],
    [new Response('{"status":"weird","retcode":0}'), 'ONEBOT_ERROR'],
  ];
  for (const [response, code] of cases) {
    await assert.rejects(
      deliverDigest(digest, { ...base, mode: 'text', groupId: 1, maxAttempts: 1, transport: () => response }),
      (error) => error instanceof DeliveryError && error.code === code && error.action === 'send_group_msg',
    );
  }
});

test('does not report asynchronous acceptance as a completed delivery', async () => {
  for (const data of [null, { file_id: 'pending-but-unconfirmed' }]) {
    const { calls, transport } = capture(new Response(JSON.stringify({ status: 'async', retcode: 0, data })));
    await assert.rejects(
      deliverDigest(digest, { ...base, mode: 'text', groupId: 1, transport }),
      (error) => error instanceof DeliveryError && error.code === 'ONEBOT_ASYNC_PENDING' && error.details.status === 'async',
    );
    assert.equal(calls.length, 1, 'an unconfirmed protocol result is not retried or marked successful');
  }
});

test('requires non-null OneBot result data but accepts an empty synchronous result object', async () => {
  for (const body of [
    { status: 'ok', retcode: 0, data: null },
    { status: 'ok', retcode: 0 },
  ]) {
    const { calls, transport } = capture(new Response(JSON.stringify(body)));
    await assert.rejects(
      deliverDigest(digest, { ...base, mode: 'text', groupId: 1, transport }),
      (error) => error instanceof DeliveryError && error.code === 'INVALID_ONEBOT_DATA',
    );
    assert.equal(calls.length, 1, 'protocol failure does not retry');
  }
  const { transport } = capture(new Response(JSON.stringify({ status: 'ok', retcode: 0, data: {} })));
  const result = await deliverDigest(digest, { ...base, mode: 'text', groupId: 1, transport });
  assert.equal(result.ok, true);
  assert.equal(result.confirmation, 'confirmed');
  assert.deepEqual(result.data, {});
});

test('rejects oversized responses from content-length and streamed chunks', async () => {
  const huge = new Response(JSON.stringify({ retcode: 0, padding: 'x'.repeat(100) }));
  await assert.rejects(deliverDigest(digest, { ...base, mode: 'text', groupId: 1, transport: () => huge, maxResponseBytes: 64 }), { code: 'RESPONSE_TOO_LARGE' });
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"retcode":0,"padding":"'));
      controller.enqueue(new TextEncoder().encode('x'.repeat(100)));
      controller.close();
    },
  });
  const chunked = new Response(stream);
  await assert.rejects(deliverDigest(digest, { ...base, mode: 'text', groupId: 1, transport: () => chunked, maxResponseBytes: 64 }), { code: 'RESPONSE_TOO_LARGE' });
});

test('accepts a response exactly at the configured byte limit', async () => {
  const body = JSON.stringify({ retcode: 0, data: {} });
  const { transport } = capture(new Response(body));
  const result = await deliverDigest(digest, { ...base, mode: 'text', groupId: 1, maxResponseBytes: Buffer.byteLength(body), transport });
  assert.equal(result.ok, true);
});

test('rejects transport errors and transport timeout without reporting success', async () => {
  await assert.rejects(deliverDigest(digest, { ...base, mode: 'text', groupId: 1, maxAttempts: 1, transport: () => { throw new Error('socket closed'); } }), { code: 'TRANSPORT_ERROR' });
  const start = Date.now();
  await assert.rejects(
    deliverDigest(digest, { ...base, mode: 'text', groupId: 1, timeoutMs: 20, maxAttempts: 1, transport: () => new Promise(() => {}) }),
    { code: 'TIMEOUT', action: 'send_group_msg' },
  );
  assert.ok(Date.now() - start < 1000);
});

test('overall timeout also covers a slow streaming response body', async () => {
  let readStarted;
  const started = new Promise((resolve) => { readStarted = resolve; });
  const stream = new ReadableStream({
    async start(controller) {
      controller.enqueue(new TextEncoder().encode('{"retcode":0,"data":'));
      readStarted();
      await new Promise(() => {});
    },
  });
  await assert.rejects(
    deliverDigest(digest, { ...base, mode: 'text', groupId: 1, timeoutMs: 20, transport: () => new Response(stream) }),
    { code: 'TIMEOUT' },
  );
  await started;
});

test('PDF font failures happen before network and preserve the structured error', async () => {
  const { calls, transport } = capture();
  await assert.rejects(
    deliverDigest(digest, { ...base, mode: 'pdf', groupId: 1, fontPath: '/missing/font.ttf', transport }),
    { code: 'FONT_NOT_FOUND' },
  );
  assert.equal(calls.length, 0);
});

test('PDF rendering failures reject before transport without being retried as network errors', async () => {
  const { calls, transport } = capture();
  await assert.rejects(
    deliverDigest(digest, { ...base, mode: 'pdf', groupId: 1, fontPath: fileURLToPath(new URL('../fixtures/digest.json', import.meta.url)), transport }),
    (error) => error.code === 'PDF_RENDER_FAILED' && error.cause instanceof Error,
  );
  assert.equal(calls.length, 0);
});

test('retries transient failures and reports the successful attempt count', async () => {
  const calls = [];
  let attempt = 0;
  const transport = (request) => {
    calls.push(request);
    attempt += 1;
    if (attempt === 1) throw new Error('connection reset');
    if (attempt === 2) return new Response(JSON.stringify({ retcode: 1 }), { status: 503 });
    return success({ message_id: 9 });
  };
  const result = await deliverDigest(digest, {
    ...base, mode: 'text', groupId: 1, transport, maxAttempts: 3, retryDelayMs: 1,
  });
  assert.equal(result.attempts, 3);
  assert.equal(calls.length, 3);
  assert.equal(new Set(calls.map(({ body }) => body)).size, 1);
});

test('retries PDF uploads with the exact same base64 file payload', async () => {
  const calls = [];
  const result = await deliverDigest(emptySummaryDigest, {
    ...base,
    mode: 'pdf',
    groupId: 1,
    maxAttempts: 2,
    retryDelayMs: 1,
    transport: (request) => {
      calls.push(request);
      return calls.length === 1 ? new Response('{"retcode":1}', { status: 429, headers: { 'retry-after': '0' } }) : success();
    },
  });
  assert.equal(result.attempts, 2);
  assert.equal(calls[0].params.file, calls[1].params.file);
  assert.match(calls[0].params.file, /^base64:\/\/JVBER/);
  assert.deepEqual(calls.map(({ attempt }) => attempt), [1, 2]);
});

test('does not retry OneBot errors, malformed responses, or permanent HTTP failures', async () => {
  for (const [response, code] of [
    [new Response('{"retcode":100,"message":"denied"}'), 'ONEBOT_ERROR'],
    [new Response('not json'), 'INVALID_JSON'],
    [new Response('{"retcode":"0","data":{}}'), 'INVALID_RETCODE'],
    [new Response('{"retcode":1}', { status: 400 }), 'HTTP_ERROR'],
  ]) {
    const { calls, transport } = capture(response);
    await assert.rejects(deliverDigest(digest, {
      ...base, mode: 'text', groupId: 1, transport, maxAttempts: 3, retryDelayMs: 1,
    }), { code });
    assert.equal(calls.length, 1);
  }
});

test('shares a timeout budget across attempts and aborts timed-out transports', async () => {
  const signals = [];
  const started = Date.now();
  await assert.rejects(deliverDigest(digest, {
    ...base,
    mode: 'text',
    groupId: 1,
    timeoutMs: 50,
    maxAttempts: 2,
    retryDelayMs: 1,
    transport: ({ signal }) => {
      signals.push(signal);
      if (signals.length === 1) throw new Error('temporary disconnect');
      return new Promise(() => {});
    },
  }), (error) => error.code === 'TIMEOUT' && error.details.attempts === 2);
  assert.equal(signals.length, 2);
  assert.equal(signals[0], signals[1]);
  assert.equal(signals[0].aborted, true);
  assert.ok(Date.now() - started < 1000);
});


test('only a confirmed non-null result permits a consumer success dedup write', async () => {
  const completed = new Set();
  const deliverAndMark = async (transport, options = {}) => {
    await deliverDigest(digest, {
      ...base, mode: 'text', groupId: 1, maxAttempts: 1, transport, ...options,
    });
    // A consumer records the digest only after this Promise has resolved.
    completed.add(digest.title);
  };

  for (const [response, code] of [
    [success(null), 'INVALID_ONEBOT_DATA'],
    [new Response(JSON.stringify({ status: 'async', retcode: 0, data: {} })), 'ONEBOT_ASYNC_PENDING'],
    [new Response(JSON.stringify({ status: 'ok', retcode: '0', data: {} })), 'INVALID_RETCODE'],
    [new Response('{"retcode":1}', { status: 503 }), 'HTTP_ERROR'],
    [new Response('bad json'), 'INVALID_JSON'],
  ]) {
    await assert.rejects(deliverAndMark(() => response), { code });
    assert.equal(completed.size, 0, code);
  }
  await assert.rejects(deliverAndMark(() => new Promise(() => {}), { timeoutMs: 20 }), { code: 'TIMEOUT' });
  assert.equal(completed.size, 0);

  await deliverAndMark(() => success({}));
  assert.equal(completed.size, 1);
  await deliverAndMark(() => success({ message_id: 1 }));
  assert.equal(completed.size, 1, 'the same digest is idempotent');
});

test('validates retry settings before any transport call', async () => {
  for (const options of [{ maxAttempts: 0 }, { maxAttempts: 1.5 }, { retryDelayMs: -1 }, { retryDelayMs: 1.5 }]) {
    const { calls, transport } = capture();
    await assert.rejects(deliverDigest(digest, { ...base, mode: 'text', groupId: 1, transport, ...options }));
    assert.equal(calls.length, 0);
  }
});

test('reports exhausted retries without converting the last failure into success', async () => {
  const { calls, transport } = capture(new Response('{"retcode":1}', { status: 503 }));
  await assert.rejects(deliverDigest(digest, {
    ...base, mode: 'text', groupId: 1, transport, maxAttempts: 2, retryDelayMs: 1,
  }), (error) => error.code === 'HTTP_ERROR' && error.details.status === 503 && error.details.attempts === 2);
  assert.equal(calls.length, 2);
});

test('overall timeout interrupts Retry-After and other retry delays', async () => {
  const { calls, transport } = capture(new Response('{"retcode":1}', { status: 429, headers: { 'retry-after': '60' } }));
  const started = Date.now();
  await assert.rejects(deliverDigest(digest, {
    ...base, mode: 'text', groupId: 1, transport, timeoutMs: 20, maxAttempts: 2,
  }), (error) => error.code === 'TIMEOUT' && error.details.attempts === 1);
  assert.equal(calls.length, 1);
  assert.ok(Date.now() - started < 1000);
});
