import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDigestPdf, DEFAULT_FONT_PATH, renderPdfBuffer } from '../src/index.js';
import { digest, emptySummaryDigest, inspectPdf } from './helpers.js';

test('renders extractable Chinese text, complete content, and page numbers', async () => {
  const pdf = await renderPdfBuffer(digest);
  assert.ok(Buffer.isBuffer(pdf));
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  const parsed = await inspectPdf(pdf);
  assert.ok(parsed.pageCount > 1, 'long fixture must paginate');
  assert.match(parsed.text, /中文标题：可检索、可点击的摘要 PDF/);
  assert.match(parsed.text, /本条包含中文标点、English 与数字 2026/);
  assert.match(parsed.text, /正文同样保留在 PDF 中/);
  assert.match(parsed.text, /第 1 \/ 2 页/);
  assert.match(parsed.text, /标签：\["AI","开源"\]/);
  const expectedText = formatExpectedLongText(digest.items[2].summary);
  assert.ok(parsed.text.includes(expectedText));
});

function formatExpectedLongText(summary) { return summary; }

test('creates one or more clickable link annotations for every original URL', async () => {
  const parsed = await inspectPdf(await renderPdfBuffer(digest));
  for (const item of digest.items) assert.ok(parsed.links.includes(item.url), `missing link ${item.url}`);
});

test('renders an explicit placeholder for an empty summary', async () => {
  const parsed = await inspectPdf(await renderPdfBuffer(emptySummaryDigest));
  assert.match(parsed.text, /摘要：暂无摘要/);
});

test('createDigestPdf writes atomically, returns the same Buffer, and supports fontPath', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dsh-digest-pdf-'));
  const outputPath = path.join(directory, 'nested', '摘要.pdf');
  const result = await createDigestPdf(emptySummaryDigest, { outputPath, fontPath: DEFAULT_FONT_PATH });
  const saved = await readFile(outputPath);
  assert.deepEqual(saved, result);
  assert.deepEqual((await readdir(path.dirname(outputPath))).sort(), ['摘要.pdf']);
});

test('failed rendering or writing never leaves a partial file', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dsh-digest-failure-'));
  const outputPath = path.join(directory, 'digest.pdf');
  await assert.rejects(createDigestPdf(digest, { outputPath, fontPath: path.join(directory, 'missing.ttf') }), { code: 'FONT_NOT_FOUND' });
  assert.deepEqual(await readdir(directory), []);
  await writeFile(outputPath, 'existing file');
  await assert.rejects(createDigestPdf(digest, { outputPath, fontPath: path.join(directory, 'missing.ttf') }));
  assert.equal(await readFile(outputPath, 'utf8'), 'existing file');
  await assert.rejects(createDigestPdf({ ...digest, items: [] }, { outputPath: path.join(directory, 'other.pdf') }), /items/);
  assert.deepEqual((await readdir(directory)).sort(), ['digest.pdf']);
});

test('rejects missing items before PDF generation', async () => {
  await assert.rejects(renderPdfBuffer({ ...digest, items: [] }), /at least one/);
});

test('renders metadata and one link per deduplicated item', async () => {
  const first = { ...digest.items[0], title: '唯一原链接', url: 'https://example.com:443/articles/1' };
  const duplicate = { ...digest.items[1], title: '重复原链接', url: 'https://example.com/articles/1' };
  const parsed = await inspectPdf(await renderPdfBuffer({ ...digest, items: [first, duplicate] }));
  assert.equal(parsed.pageCount, 1);
  assert.match(parsed.text, /唯一原链接/);
  assert.doesNotMatch(parsed.text, /重复原链接/);
  assert.deepEqual(parsed.links, ['https://example.com/articles/1']);
  assert.equal(parsed.metadata.Title, digest.title);
  assert.equal(parsed.metadata.Author, digest.source);
});
