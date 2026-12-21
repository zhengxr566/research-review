/**
 * Search inside one PDF: finds a phrase on every page (the PDF's own text, or the recognised text of a
 * scanned page) and returns where it is, as rectangles in page fractions (0–1) for highlighting.
 * Spaces and line breaks are ignored when matching, so a phrase broken over two lines, or Japanese text
 * with stray spaces between characters, is still found. Case and full-width / half-width forms are ignored.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { NRect, OcrPage } from '../db';

interface Piece {
  x: number;
  y: number;
  w: number;
  h: number;
  len: number;
}
export interface PageIndex {
  text: string; // normalised text without spaces
  at: { piece: number; ch: number }[]; // for each character of text: which piece it comes from, and where in it
  pieces: Piece[];
}
export interface Hit {
  page: number;
  rects: NRect[];
}

const fold = (s: string) => s.normalize('NFKC').toLowerCase();
export const normQuery = (q: string) => fold(q).replace(/\s+/g, '');

function build(items: { str: string; x: number; y: number; w: number; h: number }[]): PageIndex {
  const idx: PageIndex = { text: '', at: [], pieces: [] };
  items.forEach((it) => {
    const s = [...fold(it.str)];
    const p = idx.pieces.push({ x: it.x, y: it.y, w: it.w, h: it.h, len: s.length }) - 1;
    s.forEach((ch, i) => {
      if (/\s/.test(ch)) return;
      idx.text += ch;
      idx.at.push({ piece: p, ch: i });
    });
  });
  return idx;
}

/** the text of one page with each run's position: from the PDF, or from text recognition */
export async function indexPage(doc: PDFDocumentProxy, num: number, ocr?: OcrPage): Promise<PageIndex> {
  if (ocr) return build(ocr.lines.flatMap((l) => l.words.map(([x, w, str]) => ({ str, x, y: l.y, w, h: l.h }))));
  const page = await doc.getPage(num);
  const vp = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  const items: { str: string; x: number; y: number; w: number; h: number }[] = [];
  for (const it of tc.items as { str?: string; transform: number[]; width: number; height: number }[]) {
    if (!it.str) continue;
    const [, , , d, e, f] = it.transform;
    const fh = it.height || Math.abs(d) || 10;
    // the run's box in PDF units (baseline at f), then in page fractions
    const [x1, y1, x2, y2] = vp.convertToViewportRectangle([e, f - fh * 0.22, e + it.width, f + fh * 0.88]);
    items.push({
      str: it.str,
      x: Math.min(x1, x2) / vp.width,
      y: Math.min(y1, y2) / vp.height,
      w: Math.abs(x2 - x1) / vp.width,
      h: Math.abs(y2 - y1) / vp.height,
    });
  }
  return build(items);
}

/** every place q occurs on a page; a match spread over several runs gets one rectangle per run */
export function findOnPage(idx: PageIndex, q: string, page: number): Hit[] {
  const out: Hit[] = [];
  if (!q) return out;
  for (let from = 0; ; ) {
    const i = idx.text.indexOf(q, from);
    if (i < 0) break;
    const parts = new Map<number, [number, number]>();
    for (let k = i; k < i + q.length; k++) {
      const { piece, ch } = idx.at[k];
      const p = parts.get(piece);
      parts.set(piece, p ? [Math.min(p[0], ch), Math.max(p[1], ch + 1)] : [ch, ch + 1]);
    }
    const rects: NRect[] = [];
    for (const [pi, [a, b]] of parts) {
      const p = idx.pieces[pi];
      const cw = p.len ? p.w / p.len : p.w; // characters taken as equally wide within a run
      rects.push({ x: p.x + a * cw, y: p.y, w: Math.max(0.002, (b - a) * cw), h: p.h });
    }
    out.push({ page, rects });
    from = i + Math.max(1, q.length);
  }
  return out;
}
