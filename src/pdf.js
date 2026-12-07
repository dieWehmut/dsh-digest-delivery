import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import PDFDocument from 'pdfkit';
import { displayDate, displayExtraFields, displayPublishedAt, invariant, normalizeDigest } from './validation.js';

export const DEFAULT_FONT_PATH = '/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc';
const NOTO_SC_FAMILY = 'NotoSerifCJKsc-Regular';

async function resolveFont(fontPath) {
  const selected = fontPath ?? process.env.DSH_DIGEST_FONT_PATH ?? DEFAULT_FONT_PATH;
  invariant(typeof selected === 'string' && selected.trim(), 'fontPath must be a non-empty path');
  try {
    const info = await stat(selected);
    invariant(info.isFile(), `PDF font is not a file: ${selected}`);
  } catch (cause) {
    if (cause?.code === 'ENOENT') {
      const error = new Error(`PDF font not found: ${selected}. Set DSH_DIGEST_FONT_PATH or pass fontPath.`, { cause });
      error.code = 'FONT_NOT_FOUND';
      throw error;
    }
    if (cause instanceof TypeError) throw cause;
    throw cause;
  }
  return selected;
}

function openFont(document, fontPath) {
  // PDFKit needs a named face for TrueType collections; SC covers Simplified Chinese.
  const isNotoCollection = /NotoSerifCJK.*\.ttc$/i.test(path.basename(fontPath));
  document.font(fontPath, isNotoCollection ? NOTO_SC_FAMILY : undefined);
}

function addLabelledText(document, label, value, options = {}) {
  const x = document.x;
  const y = document.y;
  const width = document.page.width - document.page.margins.left - document.page.margins.right;
  const { link, ...textOptions } = options;
  document.fontSize(10).fillColor('#334155').text(`${label}：`, x, y, { continued: true, ...textOptions });
  document.fillColor('#0f172a').text(value, { ...textOptions, link });
  document.x = document.page.margins.left;
  document.moveDown(0.2);
  return { x, y, width };
}

/**
 * Render a complete digest to an in-memory PDF Buffer.
 * @param {import('../types/index.d.ts').Digest} digest
 * @param {{ fontPath?: string }} [options]
 * @returns {Promise<Buffer>}
 */
export async function renderPdfBuffer(digest, { fontPath } = {}) {
  const normalized = normalizeDigest(digest);
  const selectedFont = await resolveFont(fontPath);
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({ size: 'A4', margins: { top: 54, right: 50, bottom: 54, left: 50 }, bufferPages: true, info: { Title: normalized.title, Author: normalized.source, Subject: 'Digest', Creator: 'dsh-digest-delivery' } });
    const output = new PassThrough();
    const chunks = [];
    let settled = false;
    const fail = (cause) => {
      if (settled) return;
      settled = true;
      const error = new Error(`PDF rendering failed: ${cause.message}`, { cause });
      error.code = 'PDF_RENDER_FAILED';
      reject(error);
    };
    output.on('data', (chunk) => chunks.push(chunk));
    output.on('error', fail);
    document.on('error', fail);
    output.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    try {
      document.pipe(output);
      openFont(document, selectedFont);
      document.fontSize(22).fillColor('#0f172a').text(normalized.title, { lineGap: 5 });
      document.moveDown(0.4);
      addLabelledText(document, '来源', normalized.source);
      addLabelledText(document, '生成时间', displayDate(normalized.generatedAt));
      document.moveDown(0.4).strokeColor('#cbd5e1').lineWidth(0.8)
        .moveTo(document.page.margins.left, document.y)
        .lineTo(document.page.width - document.page.margins.right, document.y).stroke();
      document.moveDown(1);

      normalized.items.forEach((item, index) => {
        const left = document.page.margins.left;
        const contentWidth = document.page.width - left - document.page.margins.right;
        const headingHeight = document.heightOfString(`${index + 1}. ${item.title}`, { width: contentWidth });
        if (document.y + headingHeight + 50 > document.page.height - document.page.margins.bottom) document.addPage();
        document.fontSize(15).fillColor('#1e3a5f').text(`${index + 1}. ${item.title}`, { lineGap: 3 });
        document.moveDown(0.25);
        addLabelledText(document, '来源', item.source);
        addLabelledText(document, '发布时间', displayPublishedAt(item.publishedAt));
        addLabelledText(document, '摘要', item.summary.trim() || '暂无摘要', { lineGap: 2, paragraphGap: 2 });
        for (const [key, value] of displayExtraFields(item.extraFields)) addLabelledText(document, key, value);
        // A dedicated link annotation remains clickable even when the URL wraps across lines.
        addLabelledText(document, '原链接', item.url, { link: item.url, underline: true });
        if (item.body?.trim()) addLabelledText(document, '正文', item.body, { lineGap: 2 });
        document.moveDown(0.55);
        if (index < normalized.items.length - 1) {
          document.strokeColor('#e2e8f0').lineWidth(0.5)
            .moveTo(left, document.y).lineTo(left + contentWidth, document.y).stroke();
          document.moveDown(0.75);
        }
      });

      const range = document.bufferedPageRange();
      const pageMarginLeft = document.page.margins.left;
      for (let index = range.start; index < range.start + range.count; index += 1) {
        document.switchToPage(index);
        const oldBottom = document.page.margins.bottom;
        document.page.margins.bottom = 0;
        document.fontSize(8).fillColor('#64748b').text(`第 ${index + 1} / ${range.count} 页 · ${normalized.source}`, pageMarginLeft, document.page.height - 32, { width: document.page.width - 100, align: 'center', lineBreak: false });
        document.page.margins.bottom = oldBottom;
      }
      document.end();
    } catch (error) {
      document.end();
      fail(error);
    }
  });
}


/**
 * Render a digest and atomically write it to outputPath.
 * No destination or temporary file is created if rendering fails.
 * @param {import('../types/index.d.ts').Digest} digest
 * @param {{ outputPath: string, fontPath?: string }} options
 * @returns {Promise<Buffer>} the bytes written to outputPath
 */
export async function createDigestPdf(digest, { outputPath, fontPath } = {}) {
  invariant(typeof outputPath === 'string' && outputPath.trim(), 'outputPath must be a non-empty path');
  const pdf = await renderPdfBuffer(digest, { fontPath });
  const destination = path.resolve(outputPath);
  const parent = path.dirname(destination);
  await mkdir(parent, { recursive: true });
  const temporary = path.join(parent, `.${path.basename(destination)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, pdf, { flag: 'wx' });
    await rename(temporary, destination);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
  return pdf;
}
