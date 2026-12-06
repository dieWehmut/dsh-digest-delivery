import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MAX_IMAGE_BYTES, DeliveryError, deliverDigest, formatDigestText } from '../src/index.js';
import { digest } from './helpers.js';

const base = { endpoint: 'http://127.0.0.1:3000/', timeoutMs: 1000 };

/** Response factories: a Response body can only be consumed once, so each call gets a fresh one. */
function success(data = { message_id: 42 }) {
  return () => new Response(JSON.stringify({ status: 'ok', retcode: 0, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function onebotFailure(retcode = 100, message = 'rejected by OneBot') {
  return () => new Response(JSON.stringify({ status: 'failed', retcode, message, data: null }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

/** Records every transport call and answers with the queued response factories; the last one repeats. */
function capture(responses = [success()]) {
  const calls = [];
  const queue = [...responses];
  const transport = (request, init) => {
    calls.push({ request, init });
    const next = queue.length > 1 ? queue.shift() : queue[0];
    return next();
  };
  return { calls, transport };
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const GIF = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.from([0x01, 0x00, 0x01, 0x00])]);
const WEBP = Buffer.concat([
  Buffer.from('RIFF', 'latin1'),
  Buffer.from([0x1a, 0x00, 0x00, 0x00]),
  Buffer.from('WEBPVP8 ', 'latin1'),
]);
const IMAGE_TEXT = '开源智能体生态每日摘要：今日要点';

function imageFile(image) {
  return 'base64://' + image.toString('base64');
}

function isDeliveryError(code) {
  return (error) => error instanceof DeliveryError && error.code === code;
}

test('image mode accepts PNG, JPEG, GIF, and WebP magic bytes', async () => {
  for (const [name, image] of [['png', PNG], ['jpeg', JPEG], ['gif', GIF], ['webp', WEBP]]) {
    const { calls, transport } = capture();
    const result = await deliverDigest(digest, { ...base, mode: 'image', image, groupId: 123, transport });
    assert.equal(result.ok, true, name);
    assert.equal(calls.length, 1, name);
    assert.equal(calls[0].request.params.message[0].data.file, imageFile(image), name);
  }
});

test('image mode rejects everything else as INVALID_IMAGE_DATA before transport', async () => {
  const rejected = [
    ['plain text', Buffer.from('not an image at all', 'utf8')],
    ['empty buffer', Buffer.alloc(0)],
    ['pdf bytes', Buffer.from('%PDF-1.7', 'latin1')],
    ['bmp bytes', Buffer.from([0x42, 0x4d, 0x36, 0x00, 0x00, 0x00])],
    ['truncated png', Buffer.from([0x89, 0x50, 0x4e])],
    ['truncated jpeg', Buffer.from([0xff, 0xd8])],
    ['gif with wrong version', Buffer.from('GIF9a', 'latin1')],
    ['riff container that is not webp', Buffer.concat([
      Buffer.from('RIFF', 'latin1'),
      Buffer.from([0x1a, 0x00, 0x00, 0x00]),
      Buffer.from('WAVEfmt ', 'latin1'),
    ])],
    ['string', 'data:image/png;base64,iVBORw0KGgo='],
    ['null', null],
    ['undefined', undefined],
    ['uint8array', new Uint8Array(PNG)],
  ];
  for (const [name, image] of rejected) {
    const { calls, transport } = capture();
    await assert.rejects(
      deliverDigest(digest, { ...base, mode: 'image', image, groupId: 123, transport }),
      isDeliveryError('INVALID_IMAGE_DATA'),
      name,
    );
    assert.equal(calls.length, 0, name);
  }
});

test('image mode rejects illegal filenames as INVALID_IMAGE_FILENAME before transport', async () => {
  const illegal = [
    'cover .png',
    'dir/cover.png',
    'dir' + String.fromCharCode(92) + 'cover.png',
    '封面.png',
    'cover.png' + String.fromCharCode(10),
    'cover.png' + String.fromCharCode(0),
    'cover:png',
    '',
    'a'.repeat(101),
    123,
    {},
  ];
  for (const imageFilename of illegal) {
    const { calls, transport } = capture();
    await assert.rejects(
      deliverDigest(digest, { ...base, mode: 'image', image: PNG, imageFilename, groupId: 123, transport }),
      isDeliveryError('INVALID_IMAGE_FILENAME'),
      String(imageFilename),
    );
    assert.equal(calls.length, 0, String(imageFilename));
  }
});

test('image mode accepts filenames within the allowed charset and length', async () => {
  for (const imageFilename of ['cover-2026_12.06.png', 'A.B_c-9', 'a'.repeat(100)]) {
    const { calls, transport } = capture();
    const result = await deliverDigest(digest, { ...base, mode: 'image', image: PNG, imageFilename, groupId: 123, transport });
    assert.equal(result.filename, imageFilename);
    assert.equal(calls.length, 1);
  }
});

test('image mode rejects images above maxImageBytes as IMAGE_TOO_LARGE and allows the exact limit', async () => {
  const image = Buffer.concat([PNG, Buffer.alloc(64)]);
  const over = capture();
  await assert.rejects(
    deliverDigest(digest, { ...base, mode: 'image', image, maxImageBytes: image.length - 1, groupId: 123, transport: over.transport }),
    (error) => error instanceof DeliveryError && error.code === 'IMAGE_TOO_LARGE'
      && error.details.bytes === image.length
      && error.details.maxImageBytes === image.length - 1,
  );
  assert.equal(over.calls.length, 0);

  const exact = capture();
  const allowed = await deliverDigest(digest, { ...base, mode: 'image', image, maxImageBytes: image.length, groupId: 123, transport: exact.transport });
  assert.equal(allowed.ok, true);
  assert.equal(exact.calls.length, 1);

  assert.equal(DEFAULT_MAX_IMAGE_BYTES, 5 * 1024 * 1024);
  const huge = Buffer.concat([PNG, Buffer.alloc(DEFAULT_MAX_IMAGE_BYTES)]);
  const byDefault = capture();
  await assert.rejects(
    deliverDigest(digest, { ...base, mode: 'image', image: huge, groupId: 123, transport: byDefault.transport }),
    (error) => error instanceof DeliveryError && error.code === 'IMAGE_TOO_LARGE'
      && error.details.maxImageBytes === DEFAULT_MAX_IMAGE_BYTES,
  );
  assert.equal(byDefault.calls.length, 0);
});

test('image mode rejects malformed maxImageBytes, imageText, and imageTextMode with TypeError before transport', async () => {
  const cases = [
    { maxImageBytes: 0 },
    { maxImageBytes: -1 },
    { maxImageBytes: 1.5 },
    { maxImageBytes: '1024' },
    { imageText: 123 },
    { imageText: {} },
    { imageTextMode: 'inline' },
    { imageTextMode: 'SEPARATE' },
    { imageTextMode: 1 },
  ];
  for (const options of cases) {
    const { calls, transport } = capture();
    await assert.rejects(
      deliverDigest(digest, { ...base, mode: 'image', image: PNG, groupId: 123, transport, ...options }),
      TypeError,
      JSON.stringify(options),
    );
    assert.equal(calls.length, 0, JSON.stringify(options));
  }
});

test('image mode without text sends one image segment with a base64:// file URI', async () => {
  for (const imageText of [undefined, '']) {
    const { calls, transport } = capture();
    const result = await deliverDigest(digest, { ...base, mode: 'image', image: PNG, imageText, groupId: 123, transport });
    assert.equal(calls.length, 1);
    const [call] = calls;
    assert.equal(call.request.action, 'send_group_msg');
    assert.equal(call.request.params.group_id, 123);
    assert.deepEqual(call.request.params.message, [{ type: 'image', data: { file: imageFile(PNG) } }]);
    assert.match(call.request.params.message[0].data.file, /^base64:\/\/[A-Za-z0-9+/]+=*$/);
    assert.deepEqual(JSON.parse(call.request.body), call.request.params);
    assert.equal(call.init.method, 'POST');
    assert.deepEqual(result, {
      ok: true,
      mode: 'image',
      action: 'send_group_msg',
      target: 'group',
      groupId: 123,
      filename: 'digest-cover.jpg',
      retcode: 0,
      data: { message_id: 42 },
      attempts: 1,
      confirmation: 'confirmed',
      textSent: false,
    });
    assert.equal('delivered' in result, false);
  }
});

test('image mode sends to a private target with send_private_msg', async () => {
  const { calls, transport } = capture();
  const result = await deliverDigest(digest, { ...base, mode: 'image', image: JPEG, userId: 7, transport });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].request.action, 'send_private_msg');
  assert.equal(calls[0].request.params.user_id, 7);
  assert.equal(result.target, 'private');
  assert.equal(result.userId, 7);
  assert.equal(result.action, 'send_private_msg');
});

test('separate mode (the default) sends the text message first and the image second', async () => {
  for (const imageTextMode of [undefined, 'separate']) {
    const { calls, transport } = capture();
    const result = await deliverDigest(digest, { ...base, mode: 'image', image: PNG, imageText: IMAGE_TEXT, imageTextMode, groupId: 123, transport });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].request.action, 'send_group_msg');
    assert.equal(calls[0].request.params.group_id, 123);
    assert.equal(calls[0].request.params.message, IMAGE_TEXT);
    assert.deepEqual(calls[1].request.params.message, [{ type: 'image', data: { file: imageFile(PNG) } }]);
    assert.equal(calls[1].request.params.group_id, 123);
    assert.equal(result.ok, true);
    assert.equal(result.textSent, true);
    assert.equal(result.attempts, 2);
    assert.equal(result.confirmation, 'confirmed');
    assert.equal(result.filename, 'digest-cover.jpg');
    assert.equal('delivered' in result, false);
  }
});

test('separate mode truncates the text message with maxChars like text mode', async () => {
  const { calls, transport } = capture();
  const result = await deliverDigest(digest, { ...base, mode: 'image', image: PNG, imageText: 'x'.repeat(50), maxChars: 10, groupId: 123, transport });
  const message = calls[0].request.params.message;
  assert.equal(Array.from(message).length, 10);
  assert.equal(message.endsWith('…'), true);
  assert.equal(calls.length, 2);
  assert.equal(result.textSent, true);
});

test('attached mode sends one request with the text segment before the image segment', async () => {
  const { calls, transport } = capture();
  const result = await deliverDigest(digest, { ...base, mode: 'image', image: PNG, imageText: IMAGE_TEXT, imageTextMode: 'attached', groupId: 123, transport });
  assert.equal(calls.length, 1);
  const message = calls[0].request.params.message;
  assert.equal(message.length, 2);
  assert.deepEqual(message[0], { type: 'text', data: { text: IMAGE_TEXT } });
  assert.deepEqual(message[1], { type: 'image', data: { file: imageFile(PNG) } });
  assert.equal(result.ok, true);
  assert.equal(result.textSent, true);
  assert.equal(result.attempts, 1);
  assert.equal(result.confirmation, 'confirmed');
});

test('attached mode keeps the full imageText and sends only the image when the text is empty', async () => {
  const full = capture();
  await deliverDigest(digest, { ...base, mode: 'image', image: PNG, imageText: IMAGE_TEXT, imageTextMode: 'attached', maxChars: 5, groupId: 123, transport: full.transport });
  assert.deepEqual(full.calls[0].request.params.message[0], { type: 'text', data: { text: IMAGE_TEXT } });

  const empty = capture();
  const result = await deliverDigest(digest, { ...base, mode: 'image', image: PNG, imageText: '', imageTextMode: 'attached', groupId: 123, transport: empty.transport });
  assert.deepEqual(empty.calls[0].request.params.message, [{ type: 'image', data: { file: imageFile(PNG) } }]);
  assert.equal(result.textSent, false);
});

test('separate mode resolves ok=false with textSent=true when only the image step fails', async () => {
  const { calls, transport } = capture([success(), onebotFailure(100, 'image rejected')]);
  const result = await deliverDigest(digest, { ...base, mode: 'image', image: PNG, imageText: IMAGE_TEXT, groupId: 123, transport });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].request.params.message, IMAGE_TEXT);
  assert.equal(result.ok, false);
  assert.equal(result.textSent, true);
  assert.equal(result.confirmation, 'failed');
  assert.equal(result.mode, 'image');
  assert.equal(result.action, 'send_group_msg');
  assert.equal(result.target, 'group');
  assert.equal(result.groupId, 123);
  assert.equal(result.filename, 'digest-cover.jpg');
  assert.equal(result.retcode, 100);
  assert.equal(result.attempts, 2);
  assert.equal(result.error.code, 'ONEBOT_ERROR');
  assert.match(result.error.message, /image rejected/);
  assert.equal(result.error.details.retcode, 100);
  assert.deepEqual(Object.keys(result).sort(), [
    'action', 'attempts', 'confirmation', 'data', 'error', 'filename', 'groupId', 'mode', 'ok', 'retcode', 'target', 'textSent',
  ]);
});

test('each separate step retries independently and the image failure still reports textSent=true', async () => {
  const { calls, transport } = capture([success(), () => new Response('gateway down', { status: 503 })]);
  const result = await deliverDigest(digest, {
    ...base, mode: 'image', image: PNG, imageText: IMAGE_TEXT, groupId: 123, transport, maxAttempts: 2, retryDelayMs: 0,
  });
  assert.equal(result.ok, false);
  assert.equal(result.textSent, true);
  assert.equal(result.error.code, 'HTTP_ERROR');
  assert.equal(result.error.details.status, 503);
  assert.equal(result.error.details.attempts, 2);
  assert.equal(result.attempts, 3);
  assert.equal(result.retcode, null);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((call) => call.request.attempt), [1, 1, 2]);
  assert.equal(calls[0].request.params.message, IMAGE_TEXT);
  assert.equal(Array.isArray(calls[1].request.params.message), true);
  assert.equal(Array.isArray(calls[2].request.params.message), true);
});

test('a failing text step rejects without sending the image, and a failing single-request image rejects', async () => {
  const textStep = capture([onebotFailure(1200, 'text rejected')]);
  await assert.rejects(
    deliverDigest(digest, { ...base, mode: 'image', image: PNG, imageText: IMAGE_TEXT, groupId: 123, transport: textStep.transport }),
    (error) => error instanceof DeliveryError && error.code === 'ONEBOT_ERROR' && error.details.retcode === 1200,
  );
  assert.equal(textStep.calls.length, 1);

  for (const options of [{ imageText: undefined }, { imageText: IMAGE_TEXT, imageTextMode: 'attached' }]) {
    const single = capture([onebotFailure(1400, 'image rejected')]);
    await assert.rejects(
      deliverDigest(digest, { ...base, mode: 'image', image: PNG, groupId: 123, transport: single.transport, ...options }),
      (error) => error instanceof DeliveryError && error.code === 'ONEBOT_ERROR' && error.details.retcode === 1400,
    );
    assert.equal(single.calls.length, 1);
  }
});

test('text and pdf delivery keep their behavior, result shape, and error codes', async () => {
  const text = capture();
  const textResult = await deliverDigest(digest, { ...base, mode: 'text', groupId: 123, transport: text.transport });
  assert.deepEqual(textResult, {
    ok: true,
    mode: 'text',
    action: 'send_group_msg',
    target: 'group',
    groupId: 123,
    retcode: 0,
    data: { message_id: 42 },
    attempts: 1,
    confirmation: 'confirmed',
  });
  assert.equal(text.calls.length, 1);
  assert.equal(text.calls[0].request.action, 'send_group_msg');
  assert.equal(text.calls[0].request.params.message, formatDigestText(digest));
  assert.equal('textSent' in textResult, false);
  assert.equal('delivered' in textResult, false);

  const truncated = capture();
  await deliverDigest(digest, { ...base, mode: 'text', groupId: 123, maxChars: 10, transport: truncated.transport });
  assert.equal(Array.from(truncated.calls[0].request.params.message).length, 10);

  const pdf = Buffer.from('%PDF-1.7', 'latin1');
  const pdfCapture = capture();
  const pdfResult = await deliverDigest(digest, { ...base, mode: 'pdf', pdf, groupId: 123, transport: pdfCapture.transport });
  assert.equal(pdfCapture.calls.length, 1);
  assert.equal(pdfCapture.calls[0].request.action, 'upload_group_file');
  assert.equal(pdfCapture.calls[0].request.params.file, 'base64://' + pdf.toString('base64'));
  assert.equal(pdfResult.filename, pdfCapture.calls[0].request.params.name);
  assert.deepEqual(Object.keys(pdfResult).sort(), [
    'action', 'attempts', 'confirmation', 'data', 'filename', 'groupId', 'mode', 'ok', 'retcode', 'target',
  ]);

  const { calls, transport } = capture();
  await assert.rejects(deliverDigest(digest, { ...base, mode: 'other', groupId: 123, transport }), TypeError);
  await assert.rejects(
    deliverDigest(digest, { ...base, mode: 'text', pdf, groupId: 123, transport }),
    (error) => error instanceof TypeError && error.message === 'pdf option is only valid in pdf mode',
  );
  assert.equal(calls.length, 0);

  const ignored = capture();
  const ignoredResult = await deliverDigest(digest, {
    ...base,
    mode: 'text',
    image: PNG,
    imageFilename: 'bad name.png',
    imageText: 'unused',
    imageTextMode: 'nope',
    maxImageBytes: -1,
    groupId: 123,
    transport: ignored.transport,
  });
  assert.equal(ignoredResult.mode, 'text');
  assert.equal(ignored.calls[0].request.params.message, formatDigestText(digest));
});
