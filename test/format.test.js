import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDigestText } from '../src/index.js';
import { digest, emptySummaryDigest } from './helpers.js';

test('formats Chinese title, metadata, empty summary, extras, and links', () => {
  const text = formatDigestText(digest);
  assert.match(text, /^开源智能体生态每日摘要/m);
  assert.match(text, /来源：DSH 测试聚合器/);
  assert.match(text, /中文标题：可检索、可点击的摘要 PDF/);
  assert.match(text, /标签：\["AI","开源"\]/);
  assert.match(text, /原链接：https:\/\/example\.com\/articles\/1\?from=digest&lang=zh/);
  assert.ok(!text.includes('正文同样保留'));
  assert.match(formatDigestText(emptySummaryDigest), /摘要：暂无摘要/);
});

test('maxChars is measured in Unicode code points and always terminates', () => {
  const short = formatDigestText(digest, { maxChars: 12 });
  assert.equal(Array.from(short).length, 12);
  assert.ok(short.endsWith('…'));
  assert.equal(formatDigestText(digest, { maxChars: 1 }), '…');
  assert.equal(formatDigestText(digest, { maxChars: 100_000 }).endsWith('…'), false);
});

test('rejects missing entries and invalid or unsafe options', () => {
  for (const items of [undefined, [], {}, null]) {
    assert.throws(() => formatDigestText({ ...digest, items }), /items/);
  }
  assert.throws(() => formatDigestText(digest, { maxChars: 0 }), /maxChars/);
  assert.throws(() => formatDigestText(digest, { maxChars: 1.5 }), /maxChars/);
  assert.throws(() => formatDigestText({ ...digest, items: [{ ...digest.items[0], summary: null }] }), /summary/);
  assert.throws(() => formatDigestText({ ...digest, items: [{ ...digest.items[0], url: 'javascript:alert(1)' }] }), /http or https/);
});

test('deduplicates normalized URLs only after validating every original item', () => {
  const first = { ...digest.items[0], title: '保留第一条', url: 'https://example.com:443/articles/1' };
  const duplicate = { ...digest.items[1], title: '不应输出重复条目', url: 'https://example.com/articles/1' };
  const distinct = { ...digest.items[2], title: '不同查询参数仍需保留', url: 'https://example.com/articles/1?from=digest' };
  const source = { ...digest, items: [first, duplicate, distinct] };
  const text = formatDigestText(source);
  assert.match(text, /1\. 保留第一条/);
  assert.match(text, /2\. 不同查询参数仍需保留/);
  assert.doesNotMatch(text, /不应输出重复条目/);
  assert.equal(source.items.length, 3, 'normalization must not mutate the caller input');
  assert.throws(() => formatDigestText({
    ...digest,
    items: [first, { ...duplicate, summary: null }],
  }), /digest\.items\[1\]\.summary/, 'duplicates cannot hide invalid entries');
});
