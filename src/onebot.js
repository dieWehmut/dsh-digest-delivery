export const BASE64_URI_PREFIX = 'base64://';
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Encode a complete PDF as a canonical OneBot base64 file URI. */
export function encodeBase64FileUri(pdf) {
  if (!Buffer.isBuffer(pdf) || pdf.length < 5 || pdf.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new TypeError('pdf must be a Buffer beginning with %PDF-');
  }
  return `${BASE64_URI_PREFIX}${pdf.toString('base64')}`;
}

/** Decode only canonical, padded base64:// URIs; never accept local paths or data URIs. */
export function decodeBase64FileUri(uri, { requirePdf = true } = {}) {
  if (typeof uri !== 'string' || !uri.startsWith(BASE64_URI_PREFIX)) {
    throw new TypeError('file must be a base64:// URI');
  }
  const payload = uri.slice(BASE64_URI_PREFIX.length);
  if (payload.length === 0 || payload.length % 4 !== 0 || !BASE64_PATTERN.test(payload)) {
    throw new TypeError('base64:// file URI must contain non-empty canonical Base64');
  }
  const bytes = Buffer.from(payload, 'base64');
  if (bytes.toString('base64') !== payload) {
    throw new TypeError('base64:// file URI contains non-canonical Base64');
  }
  if (requirePdf && (bytes.length < 5 || bytes.subarray(0, 5).toString('ascii') !== '%PDF-')) {
    throw new TypeError('base64:// file URI must contain a PDF beginning with %PDF-');
  }
  return bytes;
}
