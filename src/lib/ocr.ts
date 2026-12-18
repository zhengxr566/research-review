/**
 * Text recognition (OCR) for scanned PDFs, run on this device with Tesseract.js (Japanese + English, horizontal text).
 * The recogniser's code ships with the app (public/tesseract, copied at build time); the language data
 * (about 10 MB for jpn + eng) is downloaded once on first use and then kept by the browser.
 * Results are saved per page in db.ocrPages and shown as an invisible text layer, so they can be selected,
 * highlighted and searched like ordinary PDF text.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Worker } from 'tesseract.js';
import { db, type OcrPage } from '../db';
import { t } from '../i18n';

const asset = (p: string) => new URL(import.meta.env.BASE_URL + p, location.href).href;

export interface OcrProgress {
  page: number; // page being recognised
  done: number; // pages finished in this run
  total: number;
  stage: 'load' | 'read';
  pct: number; // 0..1 within the current stage
}

const CJK = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/;
/** Tesseract puts a space between Japanese characters: keep spaces only next to Latin text */
export function joinWords(words: string[]) {
  let out = '';
  for (const w of words) {
    if (!w) continue;
    if (out && !(CJK.test(out[out.length - 1]) || CJK.test(w[0]))) out += ' ';
    out += w;
  }
  return out;
}
export const needsSpace = (a: string, b: string) => !!a && !!b && !(CJK.test(a[a.length - 1]) || CJK.test(b[0]));

export const ocrId = (paperId: string, page: number) => `${paperId}_p${page}`;

let cancelled = false;
let busy = false;
let current: Worker | null = null;

/** Stop a running recognition (the page being read is dropped; pages already done are kept) */
export function cancelOcr() {
  cancelled = true;
  current?.terminate().catch(() => {});
  current = null;
}

async function makeWorker(onLoad: (pct: number) => void) {
  const { createWorker, OEM } = await import('tesseract.js');
  return createWorker(['jpn', 'eng'], OEM.LSTM_ONLY, {
    workerPath: asset('tesseract/worker.min.js'),
    corePath: asset('tesseract/'),
    workerBlobURL: false,
    logger: (m) => {
      if (m.status !== 'recognizing text') onLoad(typeof m.progress === 'number' ? m.progress : 0);
    },
  });
}

/** Draw a page as a grey image about 300 dpi wide (capped so huge pages stay fast) */
async function pageImage(doc: PDFDocumentProxy, num: number) {
  const page = await doc.getPage(num);
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(300 / 72, 3600 / Math.max(base.width, base.height));
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return canvas;
}

/** Recognise the given pages of a paper and save them; returns how many pages were saved */
export async function runOcr(doc: PDFDocumentProxy, paperId: string, pages: number[], onProgress: (p: OcrProgress) => void) {
  if (busy) throw new Error(t('另一篇文献正在识别，请等它完成'));
  busy = true;
  cancelled = false;
  let done = 0;
  let stage: OcrProgress['stage'] = 'load';
  let page = pages[0];
  const report = (pct: number) => onProgress({ page, done, total: pages.length, stage, pct });
  report(0);
  let worker: Worker | null = null;
  try {
    worker = await makeWorker((pct) => stage === 'load' && report(pct));
    current = worker;
    stage = 'read';
    for (page of pages) {
      if (cancelled) break;
      report(0);
      const img = await pageImage(doc, page);
      if (cancelled) break;
      const { data } = await worker.recognize(img, {}, { blocks: true, text: false });
      if (cancelled) break;
      const W = img.width;
      const H = img.height;
      const lines: OcrPage['lines'] = [];
      for (const b of data.blocks ?? [])
        for (const p of b.paragraphs)
          for (const l of p.lines) {
            const words = l.words
              .map((w) => [w.text.trim(), w.bbox, w.confidence] as const)
              .filter(([t, , c]) => t && c > 45) // low-confidence words are mostly specks and stains on the scan
              .map(([t, bb]) => [(bb.x0) / W, (bb.x1 - bb.x0) / W, t] as [number, number, string]);
            if (!words.length) continue;
            lines.push({ y: l.bbox.y0 / H, h: (l.bbox.y1 - l.bbox.y0) / H, words });
          }
      // a thin "line" lying inside a taller one is made of stroke fragments of large (bold) type: drop it
      const kept = lines.filter((a) => !lines.some((b) => b !== a && b.h > a.h * 1.6 && a.y >= b.y - a.h * 0.3 && a.y + a.h <= b.y + b.h + a.h * 0.3));
      lines.splice(0, lines.length, ...kept);
      const text = lines.map((l) => joinWords(l.words.map((w) => w[2]))).join('\n');
      await db.ocrPages.put({ id: ocrId(paperId, page), paperId, page, lines, text, at: Date.now() });
      done++;
      report(1);
    }
  } finally {
    busy = false;
    if (current === worker) current = null;
    worker?.terminate().catch(() => {});
  }
  // keep the recognised text of the whole paper on the paper too, for the library's full-text search
  const all = await db.ocrPages.where('paperId').equals(paperId).sortBy('page');
  await db.papers.update(paperId, { ocrText: all.map((p) => p.text).join('\n\n') });
  return done;
}

/** Remove the recognised text of a paper (all pages) */
export async function clearOcr(paperId: string) {
  await db.ocrPages.where('paperId').equals(paperId).delete();
  await db.papers.update(paperId, { ocrText: '' });
}

/** True when the first pages carry (almost) no text of their own: most likely a scanned PDF */
export async function looksScanned(doc: PDFDocumentProxy) {
  const n = Math.min(3, doc.numPages);
  let chars = 0;
  for (let i = 1; i <= n; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    for (const it of tc.items) chars += ('str' in it ? it.str : '').trim().length;
  }
  return chars < 30 * n;
}
