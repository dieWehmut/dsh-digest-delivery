import test from 'node:test';
import assert from 'node:assert/strict';
import { deliverDigest, displayDate, displayPublishedAt, formatDigestText, renderPdfBuffer, UNKNOWN_PUBLISHED_AT } from '../src/index.js';
import { digest, inspectPdf } from './helpers.js';

const NL = String.fromCharCode(10);
const TAB = String.fromCharCode(9);

// 缺少真实发布时间的条目：缺失、null、空白字符串三种形态。
const withoutTime = (publishedAt) => {
  const item = { ...digest.items[0], title: '缺少发布时间的条目' };
  if (publishedAt === undefined) delete item.publishedAt;
  else item.publishedAt = publishedAt;
  return { ...digest, items: [item] };
};

const generatedAt = digest.generatedAt;

test('displayPublishedAt renders the explicit placeholder for missing, null and blank values', () => {
  for (const value of [undefined, null, '', '   ', TAB + NL]) {
    assert.equal(displayPublishedAt(value), UNKNOWN_PUBLISHED_AT);
  }
  assert.equal(UNKNOWN_PUBLISHED_AT, '未知');
  assert.equal(displayPublishedAt('2026-12-05T07:00:00.000Z'), '2026-12-05T07:00:00.000Z');
  assert.equal(displayPublishedAt(new Date('2026-12-05T07:00:00.000Z')), '2026-12-05T07:00:00.000Z');
  assert.equal(displayDate(new Date('2026-12-05T07:00:00.000Z')), '2026-12-05T07:00:00.000Z');
});

test('publishedAt is optional: missing, null and blank all render the placeholder', () => {
  for (const value of [undefined, null, '', '   ']) {
    const text = formatDigestText(withoutTime(value));
    assert.equal(text.includes('发布时间：未知'), true);
  }
});

test('text mode never substitutes generatedAt or a crawl time for a missing publish time', () => {
  const text = formatDigestText(withoutTime(undefined));
  const timeLines = text.split(NL).filter((line) => line.startsWith('发布时间：'));
  assert.deepEqual(timeLines, ['发布时间：未知']);
  assert.equal(text.split('发布时间：未知').length - 1, 1);
  assert.equal(text.includes('发布时间：' + generatedAt), false);
  assert.equal(text.includes('生成时间：' + generatedAt), true);
});

test('items that do have a publish time keep it verbatim', () => {
  const text = formatDigestText(digest);
  for (const item of digest.items) {
    assert.equal(text.includes('发布时间：' + item.publishedAt), true);
  }
  assert.equal(text.includes('发布时间：未知'), false);
});

test('non-string publishedAt values are still rejected', () => {
  for (const value of [42, true, {}, [], () => 'now']) {
    assert.throws(() => formatDigestText(withoutTime(value)), /publishedAt must be a string, Date, null or undefined/);
  }
});

test('PDF renders the placeholder for a missing publish time and keeps real times', async () => {
  const missing = await inspectPdf(await renderPdfBuffer(withoutTime(undefined)));
  assert.equal(missing.text.includes('发布时间'), true);
  assert.equal(missing.text.split('未知').length - 1, 1);
  assert.equal(missing.text.includes(digest.items[0].publishedAt), false);
  const present = await inspectPdf(await renderPdfBuffer(digest));
  for (const item of digest.items) {
    assert.equal(present.text.includes(item.publishedAt), true);
  }
  assert.equal(present.text.includes('未知'), false);
});

test('text delivery sends the placeholder inside the real OneBot message', async () => {
  const calls = [];
  const transport = (request, init) => {
    calls.push({ request, init });
    return new Response(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 7 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const result = await deliverDigest(withoutTime(undefined), {
    endpoint: 'http://127.0.0.1:3000/',
    timeoutMs: 1000,
    mode: 'text',
    groupId: 12345,
    transport,
  });
  assert.equal(result.ok, true);
  assert.equal(result.action, 'send_group_msg');
  assert.equal(calls.length, 1);
  const { request } = calls[0];
  assert.equal(request.params.message.includes('发布时间：未知'), true);
  assert.equal(JSON.parse(request.body).message, request.params.message);
});
