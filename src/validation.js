const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function invariant(condition, message, ErrorType = TypeError) {
  if (!condition) throw new ErrorType(message);
}

export function validateDigest(digest) {
  invariant(isRecord(digest), 'digest must be an object');
  for (const key of ['title', 'source']) {
    invariant(typeof digest[key] === 'string' && digest[key].trim(), `digest.${key} must be a non-empty string`);
  }
  invariant(
    (typeof digest.generatedAt === 'string' && digest.generatedAt.trim()) || digest.generatedAt instanceof Date,
    'digest.generatedAt must be a non-empty string or Date',
  );
  invariant(Array.isArray(digest.items) && digest.items.length > 0, 'digest.items must contain at least one item');
  digest.items.forEach((item, index) => {
    const prefix = `digest.items[${index}]`;
    invariant(isRecord(item), `${prefix} must be an object`);
    for (const key of ['title', 'source', 'url']) {
      invariant(typeof item[key] === 'string' && item[key].trim(), `${prefix}.${key} must be a non-empty string`);
    }
    invariant(
      item.publishedAt === undefined
        || item.publishedAt === null
        || typeof item.publishedAt === 'string'
        || item.publishedAt instanceof Date,
      `${prefix}.publishedAt must be a string, Date, null or undefined when provided`,
    );
    invariant(typeof item.summary === 'string', `${prefix}.summary must be a string (it may be empty)`);
    invariant(item.body === undefined || typeof item.body === 'string', `${prefix}.body must be a string when provided`);
    invariant(item.extraFields === undefined || isRecord(item.extraFields), `${prefix}.extraFields must be an object when provided`);
    let url;
    try { url = new URL(item.url); } catch { throw new TypeError(`${prefix}.url must be a valid absolute URL`); }
    invariant(['http:', 'https:'].includes(url.protocol), `${prefix}.url must use http or https`);
  });
  return digest;
}

export function normalizeDigest(digest) {
  validateDigest(digest);
  const seen = new Set();
  const items = digest.items.filter((item) => {
    const key = new URL(item.url).href;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return items.length === digest.items.length ? digest : { ...digest, items };
}

export function displayDate(value) {
  return value instanceof Date ? value.toISOString() : value;
}

/** Placeholder rendered when an item has no real publish time; never substitute generatedAt or a crawl time. */
export const UNKNOWN_PUBLISHED_AT = '未知';

/** publishedAt is optional: missing, null or blank renders the explicit placeholder. */
export function displayPublishedAt(value) {
  if (value === undefined || value === null) return UNKNOWN_PUBLISHED_AT;
  const text = displayDate(value);
  return typeof text === 'string' && text.trim() ? text : UNKNOWN_PUBLISHED_AT;
}

export function displayExtraFields(extraFields = {}) {
  return Object.entries(extraFields).map(([key, value]) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return [key, text === undefined ? String(value) : text];
  });
}
