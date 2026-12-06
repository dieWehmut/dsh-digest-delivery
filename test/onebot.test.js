import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeBase64FileUri, encodeBase64FileUri } from '../src/index.js';
import { deliverDigest } from '../src/delivery.js';
import { digest } from './helpers.js';

const pdf = Buffer.from('%PDF-test\n%%EOF\n');

test('encodes a PDF as a strict canonical base64 file URI', () => {
  const uri = encodeBase64FileUri(pdf);
  assert.match(uri, /^base64:\/\/(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/);
  assert.deepEqual(decodeBase64FileUri(uri), pdf);
});

test('rejects malformed file URIs and non-canonical or truncated Base64', () => {
  const canonical = pdf.toString('base64');
  const invalid = [
    '', canonical, `data:application/pdf;base64,${canonical}`, `file:///tmp/digest.pdf`,
    '/tmp/digest.pdf', 'base64://', 'BASE64://' + canonical,
    'base64://JVBERi0', 'base64://A', 'base64://A===',
    'base64://AA=A', 'base64://AA==AA==', 'base64://AAAA\n',
    'base64://AA-_', 'base64://AAAA ', 'base64://AB==',
  ];
  for (const uri of invalid) assert.throws(() => decodeBase64FileUri(uri), TypeError, uri);
});

test('rejects non-PDF bytes and malformed PDF input before a URI can be sent', () => {
  for (const value of [undefined, null, '', '%PDF-injected', Buffer.from('plain'), Buffer.alloc(0)]) {
    assert.throws(() => encodeBase64FileUri(value), TypeError);
  }
  assert.throws(() => decodeBase64FileUri(`base64://${Buffer.from('not-a-pdf').toString('base64')}`), /must contain a PDF/);
  assert.deepEqual(decodeBase64FileUri('base64://AA==', { requirePdf: false }), Buffer.from([0]));
});
