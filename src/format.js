import { displayDate, displayExtraFields, displayPublishedAt, invariant, normalizeDigest } from './validation.js';

export const DEFAULT_MAX_CHARS = 12_000;

/** Truncate by code points, appending a single ellipsis when characters are dropped. */
export function truncateCodePoints(text, maxChars) {
  const characters = Array.from(text);
  if (characters.length <= maxChars) return text;
  if (maxChars === 1) return '…';
  return `${characters.slice(0, maxChars - 1).join('').trimEnd()}…`;
}

/**
 * Format a digest as plain text suitable for a OneBot message.
 * @param {import('../types/index.d.ts').Digest} digest
 * @param {{ maxChars?: number }} [options]
 * @returns {string}
 */
export function formatDigestText(digest, { maxChars = DEFAULT_MAX_CHARS } = {}) {
  const normalized = normalizeDigest(digest);
  invariant(Number.isSafeInteger(maxChars) && maxChars > 0, 'maxChars must be a positive safe integer');
  const lines = [normalized.title, `来源：${normalized.source}`, `生成时间：${displayDate(normalized.generatedAt)}`, ''];
  normalized.items.forEach((item, index) => {
    lines.push(`${index + 1}. ${item.title}`);
    lines.push(`来源：${item.source}`);
    lines.push(`发布时间：${displayPublishedAt(item.publishedAt)}`);
    lines.push(`摘要：${item.summary.trim() || '暂无摘要'}`);
    for (const [key, value] of displayExtraFields(item.extraFields)) lines.push(`${key}：${value}`);
    lines.push(`原链接：${item.url}`, '');
  });
  return truncateCodePoints(lines.join('\n').trimEnd(), maxChars);
}
