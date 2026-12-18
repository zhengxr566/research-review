import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { arxivDoi, findArxivId } from './crossref';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export { pdfjs };

// character maps let pdf.js read the text of CJK (Japanese, Chinese, Korean) fonts, so it can be selected and searched
const asset = (p: string) => new URL(import.meta.env.BASE_URL + p, location.href).href;

export async function loadPdf(data: ArrayBuffer) {
  return pdfjs.getDocument({ data: new Uint8Array(data), cMapUrl: asset('pdfjs/cmaps/'), cMapPacked: true, standardFontDataUrl: asset('pdfjs/standard_fonts/') }).promise;
}

export interface ExtractedInfo {
  title?: string;
  authors: string[];
  year?: number;
  doi?: string;
  fullText: string;
}

const DOI_RE = /\b(10\.\d{4,9}\/[^\s"<>�￿]+)/i;
const cleanDoi = (d: string) => d.replace(/[.,;)\]}>]+$/, '');

/** Publication year from the first page: copyright / published lines first, otherwise the most frequent plausible year */
export function guessYear(text: string): number | undefined {
  const max = new Date().getFullYear() + 1;
  const ok = (y: number) => y >= 1900 && y <= max;
  const strong = /(?:©|\(c\)|copyright|published(?: online)?|accepted|available online|issued|发表|出版|発行)[^\n]{0,40}?\b((?:19|20)\d{2})\b/gi;
  const hits: number[] = [];
  for (const m of text.matchAll(strong)) if (ok(+m[1])) hits.push(+m[1]);
  if (hits.length) return Math.max(...hits);
  const count = new Map<number, number>();
  for (const m of text.matchAll(/\b((?:19|20)\d{2})\b/g)) if (ok(+m[1])) count.set(+m[1], (count.get(+m[1]) ?? 0) + 1);
  let best: [number, number] | undefined;
  count.forEach((n, y) => {
    if (!best || n > best[1] || (n === best[1] && y > best[0])) best = [y, n];
  });
  return best?.[0];
}

export async function extractInfo(data: ArrayBuffer, fileName: string): Promise<ExtractedInfo> {
  const doc = await loadPdf(data);
  const info: ExtractedInfo = { authors: [], fullText: '' };
  try {
    const meta = await doc.getMetadata();
    const i = meta.info as Record<string, unknown>;
    const t = typeof i?.Title === 'string' ? i.Title.trim() : '';
    if (t && t.length > 5 && !/^(untitled|microsoft word|doi)/i.test(t) && !/\.(docx?|pdf|tex)$/i.test(t)) info.title = t;
    const a = typeof i?.Author === 'string' ? i.Author.trim() : '';
    if (a) {
      const sep = a.includes(';') ? /;/ : / and |&/.test(a) ? /,?\s+(?:and|&)\s+|,\s*/ : (a.match(/,/g) ?? []).length === 1 ? /$^/ : /,/;
      info.authors = a.split(sep).map((s) => s.trim()).filter(Boolean);
    }
    // weak guess (file creation date); replaced below by what the first page says
    const d = typeof i?.CreationDate === 'string' ? i.CreationDate.match(/D:(\d{4})/) : null;
    if (d) info.year = parseInt(d[1]);
    // many publishers record the DOI in the document properties
    const xmp = meta.metadata as unknown as { get?: (k: string) => unknown } | null;
    const cand = [i?.doi, i?.DOI, i?.Subject, i?.Keywords, xmp?.get?.('prism:doi'), xmp?.get?.('dc:identifier'), xmp?.get?.('pdfx:doi')]
      .filter((v) => typeof v === 'string')
      .join(' ');
    const dm = cand.match(DOI_RE);
    if (dm) info.doi = cleanDoi(dm[1]);
  } catch {
    /* ignore */
  }
  const texts: string[] = [];
  let firstPageLines: { str: string; h: number }[] = [];
  const maxPages = Math.min(doc.numPages, 200);
  for (let p = 1; p <= maxPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const items = tc.items as { str: string; transform: number[]; hasEOL?: boolean }[];
    texts.push(items.map((it) => it.str + (it.hasEOL ? '\n' : '')).join(''));
    if (p === 1) firstPageLines = items.filter((it) => it.str.trim()).map((it) => ({ str: it.str, h: Math.abs(it.transform[3]) }));
  }
  info.fullText = texts.join('\n\n');
  if (!info.doi) {
    // join a DOI broken after the slash ("10.1016/ j.xxx") before matching
    // only look before the reference list: DOIs there belong to cited papers, not this one
    const joinBroken = (x: string) => x.replace(/(10\.\d{4,9}\/)\s+/g, '$1');
    const refAt = info.fullText.slice(500).search(/\n\s*(references|bibliography|literature cited|参考文献|引用文献|参考資料|文献)\s*\n/i);
    const head = info.fullText.slice(0, Math.min(20000, refAt >= 0 ? refAt + 500 : 20000));
    const m = joinBroken(texts[0] ?? '').match(DOI_RE) ?? joinBroken(head).match(DOI_RE);
    if (m) info.doi = cleanDoi(m[1]);
  }
  if (!info.doi) {
    // arXiv papers carry no DOI in the text, but the first page is stamped "arXiv:2301.12345v2"
    const ax = findArxivId((texts[0] ?? '').slice(0, 6000));
    if (ax) info.doi = arxivDoi(ax);
  }
  const y = guessYear(texts[0] ?? '');
  if (y) info.year = y;
  if (!info.title && firstPageLines.length) {
    // guess: largest font text on first page
    const maxH = Math.max(...firstPageLines.map((l) => l.h));
    const t = firstPageLines
      .filter((l) => l.h >= maxH * 0.95)
      .map((l) => l.str)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (t.length > 8 && t.length < 300) info.title = t;
  }
  if (!info.title) info.title = fileName.replace(/\.pdf$/i, '');
  await doc.destroy();
  return info;
}
