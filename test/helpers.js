import { readFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

export const digest = JSON.parse(await readFile(new URL('../fixtures/digest.json', import.meta.url), 'utf8'));
export const emptySummaryDigest = JSON.parse(await readFile(new URL('../fixtures/empty-summary.json', import.meta.url), 'utf8'));

export async function inspectPdf(buffer) {
  const task = getDocument({ data: new Uint8Array(buffer), useSystemFonts: true });
  const document = await task.promise;
  const { info: metadata } = await document.getMetadata();
  const pages = [];
  for (let number = 1; number <= document.numPages; number += 1) {
    const page = await document.getPage(number);
    const text = await page.getTextContent();
    const annotations = await page.getAnnotations();
    pages.push({
      text: text.items.map((item) => item.str).join(''),
      links: annotations.filter((item) => item.subtype === 'Link').map((item) => item.url),
    });
  }
  await task.destroy();
  return {
    pageCount: document.numPages,
    pages,
    text: pages.map((page) => page.text).join('\n'),
    links: pages.flatMap((page) => page.links),
    metadata,
  };
}
