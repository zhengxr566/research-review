import { useLiveQuery } from 'dexie-react-hooks';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { db, type Annotation, type NRect, type OcrPage, type OutlineEntry } from '../db';
import { cancelOcr, clearOcr, looksScanned, needsSpace, runOcr, type OcrProgress } from '../lib/ocr';
import { addAnnotation, addExcerptToTopic, deleteAnnotation, downloadPdfs, updatePaper } from '../lib/actions';
import { markInk, markName, markWash, PALETTE } from '../lib/marks';
import { loadPdf, pdfjs } from '../lib/pdf';
import { findOnPage, indexPage, normQuery, type Hit, type PageIndex } from '../lib/pdfSearch';
import { readPdf } from '../lib/storage';
import PanelResizer from './PanelResizer';
import ReaderNav from './ReaderNav';
import { useMenu, useStore } from '../store';
import { primeKeyboard } from '../lib/keyboard';
import AddToTopic from './AddToTopic';
import PaperDetails from './PaperDetails';
import PaperCards, { type CardDraft } from './PaperCards';
import { sourceIdFor } from '../lib/cards';
import { ancestors, foldKey, hasKids, levelAll, levelByNumber, loadFolds, saveFolds } from '../lib/toc';
import Icon from './Icon';
import { t } from '../i18n';

const HL_COLORS = PALETTE.slice(0, 5);

/** an annotation's note, written in its card on the right; saved when leaving the field (and while pausing), Esc puts the old text back */
function NoteEdit({ value, onSave, onDone }: { value: string; onSave: (v: string) => void; onDone: (v: string) => void }) {
  const [v, setV] = useState(value);
  const ref = useRef<HTMLTextAreaElement>(null);
  const latest = useRef(v);
  latest.current = v;
  const saved = useRef(value);
  const done = useRef(false);
  const mounted = useRef(false);
  const save = (x: string) => x.trim() !== saved.current && ((saved.current = x.trim()), onSave(x.trim()));
  const finish = (x: string) => {
    if (done.current) return;
    done.current = true;
    save(x);
    onDone(x.trim());
  };
  useEffect(() => {
    mounted.current = true;
    const el = ref.current!;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
    el.closest('.ann-card')?.scrollIntoView({ block: 'nearest' });
    return () => {
      mounted.current = false;
      queueMicrotask(() => !mounted.current && finish(latest.current));
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const timer = setTimeout(() => !done.current && save(v), 800);
    return () => clearTimeout(timer);
  }, [v]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = ref.current!;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 2 + 'px';
  }, [v]);
  return (
    <textarea
      ref={ref}
      className="ann-edit"
      rows={3}
      value={v}
      placeholder={t('写批注…（点外面自动保存，Esc 取消）')}
      onChange={(e) => setV(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onBlur={() => finish(latest.current)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Escape') (e.stopPropagation(), finish(value));
        else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) (e.preventDefault(), finish(latest.current));
      }}
    />
  );
}

/** Lay recognised (OCR) words over the page as invisible text, each word stretched to the width it has on the scan */
let measureCtx: CanvasRenderingContext2D | null = null;
function drawOcr(div: HTMLDivElement, ocr: OcrPage, pw: number, ph: number) {
  measureCtx ??= document.createElement('canvas').getContext('2d');
  for (const line of ocr.lines) {
    const fs = Math.max(1, line.h * ph);
    measureCtx!.font = fs + 'px sans-serif';
    let prev = '';
    for (const [x, w, text] of line.words) {
      if (needsSpace(prev, text)) div.appendChild(document.createTextNode(' '));
      const span = document.createElement('span');
      span.className = 'ocr-word';
      span.textContent = text;
      const m = measureCtx!.measureText(text).width || 1;
      span.style.cssText = `left:${x * pw}px;top:${line.y * ph}px;font-size:${fs}px;font-family:sans-serif;transform:scaleX(${(w * pw) / m})`;
      div.appendChild(span);
      prev = text;
    }
    div.appendChild(document.createElement('br'));
  }
}

interface PageSize {
  w: number;
  h: number;
}

/** Screen pixel density; changes with Windows display scaling, Ctrl+wheel zoom or moving to another monitor */
function useDevicePixelRatio() {
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1);
  useEffect(() => {
    let mq: MediaQueryList | null = null;
    const watch = () => {
      mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      mq.addEventListener('change', onChange, { once: true });
    };
    const onChange = () => {
      setDpr(window.devicePixelRatio || 1);
      watch();
    };
    watch();
    return () => mq?.removeEventListener('change', onChange);
  }, []);
  return dpr;
}

function PdfPage({
  doc,
  num,
  size,
  scale,
  annotations,
  flashId,
  placingNote,
  onPlaceNote,
  ocr,
  marks,
}: {
  doc: PDFDocumentProxy;
  num: number;
  size: PageSize;
  scale: number;
  annotations: Annotation[];
  flashId?: string;
  placingNote: boolean;
  onPlaceNote: (page: number, x: number, y: number) => void;
  ocr?: OcrPage;
  marks?: { rects: NRect[]; cur: boolean }[]; // search matches on this page
}) {
  const ref = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const dpr = useDevicePixelRatio();

  useEffect(() => {
    const el = ref.current!;
    const io = new IntersectionObserver((es) => es.forEach((e) => setVisible(e.isIntersecting)), { rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    let renderTask: ReturnType<Awaited<ReturnType<PDFDocumentProxy['getPage']>>['render']> | null = null;
    let textLayer: InstanceType<typeof pdfjs.TextLayer> | null = null;
    (async () => {
      const page = await doc.getPage(num);
      if (cancelled) return;
      const viewport = page.getViewport({ scale });
      const canvas = canvasRef.current!;
      // one canvas pixel = one screen pixel: sizes are snapped to whole device pixels so the browser never resamples
      const pw = Math.round(size.w * scale * dpr);
      const ph = Math.round(size.h * scale * dpr);
      canvas.width = pw;
      canvas.height = ph;
      canvas.style.width = pw / dpr + 'px';
      canvas.style.height = ph / dpr + 'px';
      // align the canvas to the device-pixel grid horizontally (centred pages can start at half a pixel)
      const left = ref.current!.getBoundingClientRect().left * dpr;
      const frac = left - Math.round(left);
      canvas.style.left = frac ? -frac / dpr + 'px' : '0';
      const ctx = canvas.getContext('2d')!;
      renderTask = page.render({ canvasContext: ctx, viewport, transform: [pw / viewport.width, 0, 0, ph / viewport.height, 0, 0] });
      try {
        await renderTask.promise;
      } catch {
        return;
      }
      if (cancelled) return;
      const tdiv = textRef.current!;
      tdiv.innerHTML = '';
      if (ocr) drawOcr(tdiv, ocr, viewport.width, viewport.height); // a scanned page: use the recognised text
      else {
        textLayer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: tdiv, viewport });
        await textLayer.render();
      }
      const end = document.createElement('div');
      end.className = 'endOfContent';
      tdiv.appendChild(end);
    })();
    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayer?.cancel();
    };
  }, [visible, scale, doc, num, dpr, size.w, size.h, ocr]);

  const w = Math.round(size.w * scale * dpr) / dpr;
  const h = Math.round(size.h * scale * dpr) / dpr;
  return (
    <div
      ref={ref}
      className={'pdf-page' + (placingNote ? ' placing' : '')}
      data-page={num}
      style={{ width: w, height: h, ['--scale-factor' as string]: scale }}
      onClick={(e) => {
        if (!placingNote) return;
        const r = ref.current!.getBoundingClientRect();
        onPlaceNote(num, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
      }}
    >
      <canvas ref={canvasRef} />
      <div className="hl-layer">
        {annotations.map((a) =>
          a.kind === 'note' ? (
            <div
              key={a.id}
              className={'sticky' + (flashId === a.id ? ' flash' : '')}
              data-ann={a.id}
              style={{ left: `${a.rects[0].x * 100}%`, top: `${a.rects[0].y * 100}%` }}
              title={a.note}
            >
              <Icon name="note" size={18} />
            </div>
          ) : (
            <div key={a.id} className="hl-set">{a.rects.map((r, i) => (
              <div
                key={i}
                className={'hl' + (flashId === a.id ? ' flash' : '') + (a.topicItemIds?.length ? ' in-topic' : '')}
                data-ann={a.id}
                style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%`, background: markWash(a.color), color: markInk(a.color) }}
              />
            ))}</div>
          ),
        )}
      </div>
      {marks && marks.length > 0 && (
        <div className="find-layer">
          {marks.flatMap((m, i) => m.rects.map((r, j) => <div key={i + '-' + j} className={'find-hit' + (m.cur ? ' cur' : '')} style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }} />))}
        </div>
      )}
      <div ref={textRef} className="textLayer" />
      <div className="page-num">{num}</div>
    </div>
  );
}

function mergeRects(rects: NRect[]): NRect[] {
  const sorted = rects.filter((r) => r.w > 0.001 && r.h > 0.001).sort((a, b) => a.y - b.y || a.x - b.x);
  const out: NRect[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.y - r.y) < last.h * 0.5 && Math.abs(last.h - r.h) < last.h * 0.6 && r.x <= last.x + last.w + 0.01) {
      const x2 = Math.max(last.x + last.w, r.x + r.w);
      const y1 = Math.min(last.y, r.y);
      const y2 = Math.max(last.y + last.h, r.y + r.h);
      last.x = Math.min(last.x, r.x);
      last.w = x2 - last.x;
      last.y = y1;
      last.h = y2 - y1;
    } else out.push({ ...r });
  }
  return out;
}

const CJK_GAP = /([\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef])\s+(?=[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef])/g;
function cleanText(s: string) {
  // join hyphenated line ends, fold whitespace, and drop the breaks between Japanese / Chinese characters
  return s.replace(/-\s*\n\s*/g, '').replace(/\s+/g, ' ').replace(CJK_GAP, '$1').trim();
}

interface Sel {
  page: number;
  rects: NRect[];
  text: string;
  x: number;
  y: number;
  top: number; // top of the selection, in the same (scrolled content) coordinates
  pane: number; // the half of a split view it was made in
}

/**
 * A popup inside the scrolling page area that always stays in view: below the point it belongs to,
 * above it (above the selection) when there is no room below, and pushed in from the left and right edges.
 */
function FitPop({ x, y, top, scroller, className, children, onMouseUp, onMouseDown }: {
  x: number;
  y: number;
  top?: number;
  scroller: React.RefObject<HTMLDivElement>;
  className: string;
  children: React.ReactNode;
  onMouseUp?: (e: React.MouseEvent) => void;
  onMouseDown?: (e: React.MouseEvent) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y + 12 });
  const place = () => {
    const el = ref.current;
    const sc = scroller.current;
    if (!el || !sc) return;
    const m = 8;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const x0 = sc.scrollLeft + m;
    const x1 = sc.scrollLeft + sc.clientWidth - m;
    const y0 = sc.scrollTop + m;
    const y1 = sc.scrollTop + sc.clientHeight - m;
    const left = Math.max(x0, Math.min(x, x1 - w));
    let tp = y + 12;
    if (tp + h > y1) {
      const above = (top ?? y) - 12 - h;
      tp = above >= y0 ? above : Math.max(y0, y1 - h);
    }
    setPos((p) => (Math.abs(p.left - left) < 0.5 && Math.abs(p.top - tp) < 0.5 ? p : { left, top: tp }));
  };
  // measured before the first paint, and again whenever its size changes (a note being typed, a list opening)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(place, [x, y, top]);
  useEffect(() => {
    const ro = new ResizeObserver(place);
    if (ref.current) ro.observe(ref.current);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [x, y, top]);
  return (
    // its own natural width (not squeezed by how close it is to the right edge, which would move it again), at most the view's width
    <div ref={ref} className={className} style={{ ...pos, width: 'max-content', maxWidth: (scroller.current?.clientWidth ?? 800) - 16 }} onMouseUp={onMouseUp} onMouseDown={onMouseDown}>
      {children}
    </div>
  );
}

export default function Reader({ paperId, active }: { paperId: string; active: boolean }) {
  const paper = useLiveQuery(() => db.papers.get(paperId), [paperId]);
  const annotations = useLiveQuery(() => db.annotations.where('paperId').equals(paperId).toArray(), [paperId]) ?? [];
  const topicItems = useLiveQuery(() => db.topicItems.where('paperId').equals(paperId).toArray(), [paperId]) ?? [];
  const topics = useLiveQuery(() => db.topics.toArray(), []) ?? [];
  const ocrPages = useLiveQuery(() => db.ocrPages.where('paperId').equals(paperId).toArray(), [paperId]);
  const ocrMap = new Map((ocrPages ?? []).map((o) => [o.page, o]));
  const [scanned, setScanned] = useState(false);
  const [ocrRun, setOcrRun] = useState<OcrProgress | null>(null);
  const [ocrMenu, setOcrMenu] = useState<{ x: number; y: number } | null>(null);
  // ---- search in this PDF ----
  const [findOpen, setFindOpen] = useState(false);
  const [findQ, setFindQ] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [hitAt, setHitAt] = useState(0);
  const [finding, setFinding] = useState<{ done: number; total: number } | null>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const pageIdx = useRef(new Map<string, PageIndex>()); // "<page>:<ocr time>" → its text, kept while the PDF is open
  const ocrStop = useRef(false);
  const ocrBusy = useRef(false); // this reader is running a recognition
  const jump = useStore((s) => s.jump);
  const setStatus = useStore((s) => s.setStatus);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<PageSize[]>([]);
  const [error, setError] = useState('');
  // the page area can be split into an upper (0) and a lower (1) half, each with its own place and zoom.
  // The toolbar, contents, search and jumps act on the half last clicked.
  const [split, setSplit] = useState(false);
  const [ratio, setRatio] = useState(() => Number(localStorage.getItem('rr.splitRatio')) || 0.5);
  const [cur, setCur] = useState(0);
  const curRef = useRef(0);
  const activate = (i: number) => ((curRef.current = i), setCur(i));
  const [scales, setScales] = useState<number[]>(() => Array(2).fill(Number(localStorage.getItem('rr.scale')) || 1.3));
  const [pagesAt, setPagesAt] = useState<number[]>([1, 1]);
  const scale = scales[cur];
  const page = pagesAt[cur];
  const setScale = (v: number, i = curRef.current) => setScales((a) => (a[i] === v ? a : a.map((x, k) => (k === i ? v : x))));
  const setPage = (v: number, i = curRef.current) => setPagesAt((a) => (a[i] === v ? a : a.map((x, k) => (k === i ? v : x))));
  const [sel, setSel] = useState<Sel | null>(null);
  const [showTopicPanel, setShowTopicPanel] = useState(false);
  const [activeAnn, setActiveAnn] = useState<{ ann: Annotation; x: number; y: number; pane: number } | null>(null);
  const [flashId, setFlashId] = useState<string>();
  // left column: library tree or PDF outline; right column: annotations or details. Both remembered.
  const [left, setLeftState] = useState<'library' | 'outline' | null>(() => (localStorage.getItem('rr.readerLeft') ?? 'library') as never || null);
  const [qDraft, setQDraft] = useState<CardDraft | null>(null);
  const qLinkCount = useLiveQuery(() => db.cardLinks.where('from').equals(sourceIdFor(paperId)).count(), [paperId]) ?? 0;
  const [right, setRightState] = useState<'annotations' | 'details' | 'questions' | null>(() => (localStorage.getItem('rr.readerRight') ?? 'annotations') as never || null);
  const setLeft = (v: typeof left) => (localStorage.setItem('rr.readerLeft', v ?? ''), setLeftState(v));
  const setRight = (v: typeof right) => (localStorage.setItem('rr.readerRight', v ?? ''), setRightState(v));
  const [placingNote, setPlacingNote] = useState(false);
  // the PDF's own outline, flattened with its pages; once edited, the paper's own copy is shown instead
  const [pdfOutline, setPdfOutline] = useState<OutlineEntry[]>([]);
  const [tocEdit, setTocEdit] = useState<{ i: number; text: string } | null>(null);
  const showMenu = useMenu((s) => s.show);
  const pane0 = useRef<HTMLDivElement>(null);
  const pane1 = useRef<HTMLDivElement>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  /** the scrolling area of the half in use */
  const scrollRef = useMemo(() => ({ get current() { return (curRef.current ? pane1.current : null) ?? pane0.current; } }), []);

  // load document
  useEffect(() => {
    let d: PDFDocumentProxy | null = null;
    (async () => {
      const buf = await readPdf(paperId);
      if (!buf) return setError(t('没有找到这篇文献的 PDF 文件'));
      try {
        d = await loadPdf(buf);
        const s: PageSize[] = [];
        for (let i = 1; i <= d.numPages; i++) {
          const vp = (await d.getPage(i)).getViewport({ scale: 1 });
          s.push({ w: vp.width, h: vp.height });
        }
        setSizes(s);
        setDoc(d);
        const doc0 = d;
        const flat: OutlineEntry[] = [];
        type Node = { title: string; dest: unknown; items?: Node[] };
        const walk = async (items: Node[], level: number) => {
          for (const it of items) {
            let page = 0;
            try {
              let dest = it.dest as unknown[] | string | null;
              if (typeof dest === 'string') dest = await doc0.getDestination(dest);
              if (Array.isArray(dest)) page = (await doc0.getPageIndex(dest[0] as never)) + 1;
            } catch {
              /* an entry that points nowhere keeps page 0 */
            }
            flat.push({ title: it.title, page, level });
            await walk(it.items ?? [], level + 1);
          }
        };
        await walk(((await d.getOutline()) ?? []) as Node[], 0);
        setPdfOutline(flat);
        looksScanned(d).then(setScanned, () => {});
      } catch (e) {
        setError(t('PDF 加载失败：') + (e as Error).message);
      }
    })();
    return () => {
      d?.destroy();
    };
  }, [paperId]);

  // reading time: every time this paper comes to the front
  useEffect(() => {
    if (doc && active) void updatePaper(paperId, { lastOpenedAt: Date.now() });
  }, [doc, active, paperId]);

  useEffect(() => localStorage.setItem('rr.scale', String(scales[0])), [scales]);

  // text recognition (OCR) for scanned pages
  const startOcr = async (pages: number[]) => {
    setOcrMenu(null);
    if (!doc || ocrRun || !pages.length) return;
    ocrStop.current = false;
    ocrBusy.current = true;
    try {
      const n = await runOcr(doc, paperId, pages, setOcrRun);
      if (!ocrStop.current) setStatus(t('已识别 {n} 页文字，可以选中了', { n }));
    } catch (e) {
      if (!ocrStop.current) setStatus(t('文字识别失败：') + ((e as Error)?.message ?? String(e)));
    } finally {
      ocrBusy.current = false;
      setOcrRun(null);
      setTimeout(() => setStatus(''), 4000);
    }
  };
  const stopOcr = () => {
    ocrStop.current = true;
    cancelOcr();
    setOcrRun(null);
  };
  useEffect(() => () => {
    if (ocrBusy.current) cancelOcr(); // closing the paper stops its recognition
  }, [paperId]);
  const notRecognised = sizes.map((_, i) => i + 1).filter((n) => !ocrMap.has(n));

  const scrollToPage = useCallback(
    (n: number, yFrac = 0) => {
      const el = scrollRef.current?.querySelector<HTMLElement>(`[data-page="${n}"]`);
      if (el && scrollRef.current) scrollRef.current.scrollTop = el.offsetTop - 12 + yFrac * el.offsetHeight - (yFrac ? 120 : 0);
    },
    [],
  );

  // ---- search in this PDF ----
  const openFind = () => {
    setFindOpen(true);
    requestAnimationFrame(() => (findInput.current?.focus(), findInput.current?.select()));
  };
  /** show match i (wrapping around), placed a third of the way down the view */
  const goHit = (i: number, list = hits) => {
    if (!list.length) return;
    const k = ((i % list.length) + list.length) % list.length;
    setHitAt(k);
    const h = list[k];
    const sc = scrollRef.current;
    const el = sc?.querySelector<HTMLElement>(`[data-page="${h.page}"]`);
    if (!sc || !el) return;
    const r = h.rects[0];
    sc.scrollTop = el.offsetTop + r.y * el.offsetHeight - Math.max(sc.clientHeight / 3, Math.min(70, sc.clientHeight / 2)); // clear of the search bar
    const x = el.offsetLeft + r.x * el.offsetWidth;
    if (x < sc.scrollLeft || x > sc.scrollLeft + sc.clientWidth - 60) sc.scrollLeft = x - sc.clientWidth / 3;
  };
  useEffect(() => {
    const q = normQuery(findQ);
    if (!findOpen || !doc || !q) {
      setHits([]);
      setFinding(null);
      return;
    }
    let stop = false;
    const timer = setTimeout(async () => {
      const all: Hit[] = [];
      const n = doc.numPages;
      for (let p = 1; p <= n; p++) {
        if (stop) return;
        const o = ocrMap.get(p);
        const key = p + ':' + (o?.at ?? '');
        let idx = pageIdx.current.get(key);
        if (!idx) {
          try {
            idx = await indexPage(doc, p, o);
          } catch {
            continue;
          }
          pageIdx.current.set(key, idx);
        }
        all.push(...findOnPage(idx, q, p));
        if (p % 10 === 0 && p < n && !stop) (setFinding({ done: p, total: n }), setHits([...all]));
      }
      if (stop) return;
      setHits(all);
      setFinding(null);
      // start at the first match on or after the page being read
      const k = all.findIndex((h) => h.page >= page);
      goHit(k < 0 ? 0 : k, all);
    }, 250);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findQ, findOpen, doc, ocrPages]);
  const marksByPage = new Map<number, { rects: NRect[]; cur: boolean }[]>();
  hits.forEach((h, i) => marksByPage.set(h.page, [...(marksByPage.get(h.page) ?? []), { rects: h.rects, cur: i === hitAt }]));

  // jump requests (from topic library etc.)
  useEffect(() => {
    if (!jump || jump.paperId !== paperId || !doc || !sizes.length) return;
    const ann = annotations.find((a) => a.id === jump.annotationId);
    requestAnimationFrame(() => scrollToPage(jump.page, ann?.rects[0]?.y ?? 0));
    if (ann) {
      setFlashId(ann.id);
      setTimeout(() => setFlashId(undefined), 2400);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump?.nonce, doc, sizes.length]);

  // keep scroll position (relative) on zoom
  const zoom = (ns: number) => {
    const el = scrollRef.current;
    const ratio = el ? el.scrollTop / Math.max(1, el.scrollHeight) : 0;
    setScale(Math.min(4, Math.max(0.4, Math.round(ns * 100) / 100)));
    requestAnimationFrame(() => {
      if (el) el.scrollTop = ratio * el.scrollHeight;
    });
  };
  // Ctrl+wheel (and a trackpad pinch) anywhere in the reader zooms the PDF pages only, never the
  // whole window; the spot under the pointer stays put
  const rootRef = useRef<HTMLDivElement>(null);
  const scaleNow = useRef(scales);
  scaleNow.current = scales;
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let pending = 0;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      // the half under the pointer, else the one in use
      const i = pane1.current?.contains(e.target as Node) ? 1 : pane0.current?.contains(e.target as Node) ? 0 : curRef.current;
      const el = i ? pane1.current : pane0.current;
      if (!el) return;
      const was = scaleNow.current[i];
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      const ns = Math.min(4, Math.max(0.4, Math.round(was * Math.exp(-dy * 0.0015) * 100) / 100));
      if (ns === was) return;
      const r = el.getBoundingClientRect();
      const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      const ox = inside ? e.clientX - r.left : el.clientWidth / 2;
      const oy = inside ? e.clientY - r.top : el.clientHeight / 2;
      const fx = (el.scrollLeft + ox) / Math.max(1, el.scrollWidth);
      const fy = (el.scrollTop + oy) / Math.max(1, el.scrollHeight);
      scaleNow.current = scaleNow.current.map((x, k) => (k === i ? ns : x));
      setScale(ns, i);
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(() => {
        el.scrollLeft = fx * el.scrollWidth - ox;
        el.scrollTop = fy * el.scrollHeight - oy;
      });
    };
    root.addEventListener('wheel', onWheel, { passive: false });
    return () => root.removeEventListener('wheel', onWheel);
  }, []);
  const fitWidth = () => {
    const el = scrollRef.current;
    if (el && sizes[0]) zoom((el.clientWidth - 48) / sizes[0].w);
  };

  // ---- split view ----
  const openSplit = () => {
    setScales((a) => [a[0], a[0]]);
    setPagesAt((a) => [a[0], a[0]]);
    setSplit(true);
    activate(1); // contents, search and page numbers now move the lower half; the upper one stays put
  };
  // the lower half opens at the place being read
  useLayoutEffect(() => {
    if (!split || !pane0.current || !pane1.current) return;
    pane1.current.scrollTop = pane0.current.scrollTop;
    pane1.current.scrollLeft = pane0.current.scrollLeft;
  }, [split]);
  /** back to one view, showing what the kept half showed */
  const closeSplit = (keep = 0) => {
    const from = pane1.current;
    const at = keep === 1 && from ? { x: from.scrollLeft, y: from.scrollTop } : null;
    if (at) {
      setScales((a) => [a[1], a[1]]);
      setPagesAt((a) => [a[1], a[1]]);
    }
    setSplit(false);
    activate(0);
    setSel(null);
    setShowTopicPanel(false);
    setActiveAnn(null);
    if (at) requestAnimationFrame(() => pane0.current?.scrollTo(at.x, at.y));
  };
  const toggleSplit = () => (split ? closeSplit() : openSplit());
  /** drag the divider; dropped at the very top or bottom it closes that half, as in Word */
  const dragSplit = (e: React.PointerEvent) => {
    const box = splitRef.current?.getBoundingClientRect();
    if (!box || e.button !== 0) return;
    e.preventDefault();
    const start = ratio;
    let r = ratio;
    const move = (ev: PointerEvent) => setRatio((r = Math.min(0.98, Math.max(0.02, (ev.clientY - box.top) / box.height))));
    const end = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      document.body.classList.remove('row-resizing');
      if (r < 0.08 || r > 0.92) {
        setRatio(start > 0.08 && start < 0.92 ? start : 0.5);
        if (ev.type === 'pointerup') closeSplit(r < 0.08 ? 1 : 0);
      } else localStorage.setItem('rr.splitRatio', String(r));
    };
    document.body.classList.add('row-resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  const onScroll = (i: number) => {
    const el = i ? pane1.current : pane0.current;
    if (!el) return;
    const pages = el.querySelectorAll<HTMLElement>('[data-page]');
    const mid = el.scrollTop + el.clientHeight / 3;
    for (const p of pages) {
      if (p.offsetTop + p.offsetHeight > mid) {
        setPage(Number(p.dataset.page), i);
        break;
      }
    }
  };

  const onMouseUp = (e: React.MouseEvent, pane: number) => {
    if (showTopicPanel || placingNote) return;
    const sc = (pane ? pane1 : pane0).current!;
    const s = window.getSelection();
    if (s && !s.isCollapsed && s.rangeCount) {
      const range = s.getRangeAt(0);
      if (!sc.contains(range.commonAncestorContainer)) return; // dragged from one half into the other
      const startEl = (range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement)?.closest<HTMLElement>('[data-page]');
      if (!startEl) return;
      const pr = startEl.getBoundingClientRect();
      const rects = [...range.getClientRects()]
        .filter((r) => r.top >= pr.top - 2 && r.bottom <= pr.bottom + 2)
        .map((r) => ({ x: (r.left - pr.left) / pr.width, y: (r.top - pr.top) / pr.height, w: r.width / pr.width, h: r.height / pr.height }));
      const text = cleanText(s.toString());
      if (!text || !rects.length) return;
      const host = sc.getBoundingClientRect();
      const selTop = Math.min(...[...range.getClientRects()].map((r) => r.top));
      setSel({
        page: Number(startEl.dataset.page),
        rects: mergeRects(rects),
        text,
        x: e.clientX - host.left + sc.scrollLeft,
        y: e.clientY - host.top + sc.scrollTop,
        top: Math.min(selTop, e.clientY) - host.top + sc.scrollTop,
        pane,
      });
      setActiveAnn(null);
      return;
    }
    // click on a highlight?
    const pageEl = (e.target as HTMLElement).closest<HTMLElement>('[data-page]');
    if (!pageEl) return;
    const pr = pageEl.getBoundingClientRect();
    const px = (e.clientX - pr.left) / pr.width;
    const py = (e.clientY - pr.top) / pr.height;
    const n = Number(pageEl.dataset.page);
    const hit = annotations.find(
      (a) =>
        a.page === n &&
        (a.kind === 'note'
          ? Math.abs(a.rects[0].x - px) < 0.03 && Math.abs(a.rects[0].y + 0.01 - py) < 0.025
          : a.rects.some((r) => px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h)),
    );
    const host = sc.getBoundingClientRect();
    setSel(null);
    setActiveAnn(hit ? { ann: hit, x: e.clientX - host.left + sc.scrollLeft, y: e.clientY - host.top + sc.scrollTop, pane } : null);
  };

  /** the annotation whose note is being written on the right; `fresh`: a new sticky note, dropped again when left empty */
  const [editNote, setEditNote] = useState<{ id: string; n: number; value: string; fresh?: boolean } | null>(null);
  const noteN = useRef(0);
  const writeNote = async (id: string, fresh?: boolean) => {
    setActiveAnn(null), setRight('annotations');
    // the stored text, not the list's: leaving the same note a moment ago may have just saved it. A new number makes it a new field
    const a = await db.annotations.get(id);
    if (a) setEditNote({ id, fresh, value: a.note, n: ++noteN.current });
  };
  const highlight = async (color: string, note = '') => {
    if (!sel) return null;
    const a = await addAnnotation({ paperId, page: sel.page, kind: 'highlight', rects: sel.rects, text: sel.text, color, note });
    window.getSelection()?.removeAllRanges();
    setSel(null);
    return a;
  };

  const addSelToTopic = async (r: { topicId: string; categoryId: string | null; labels: string[]; comment: string }) => {
    if (!sel) return;
    const topic = topics.find((t) => t.id === r.topicId);
    const color = topic?.categories.find((c) => c.id === r.categoryId)?.color ?? '#a5f3fc';
    const s = sel;
    const a = await addAnnotation({ paperId, page: s.page, kind: 'highlight', rects: s.rects, text: s.text, color, note: r.comment });
    await addExcerptToTopic({ topicId: r.topicId, paperId, text: s.text, page: s.page, annotationId: a.id, categoryId: r.categoryId, labels: r.labels, comment: r.comment });
    window.getSelection()?.removeAllRanges();
    setSel(null);
    setShowTopicPanel(false);
    setStatus(t('已加入主题库「{name}」', { name: topic?.name ?? '' }));
    setTimeout(() => setStatus(''), 2500);
  };

  const topicNamesFor = (a: Annotation) =>
    (a.topicItemIds ?? [])
      .map((tid) => topicItems.find((i) => i.id === tid))
      .map((i) => i && topics.find((t) => t.id === i.topicId)?.name)
      .filter(Boolean) as string[];

  // keyboard
  useEffect(() => {
    if (!active) return;
    const h = (e: KeyboardEvent) => {
      // Ctrl +/−/0 zoom the PDF, even while typing in a side field (never the whole window)
      if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+' || e.key === ';')) return (e.preventDefault(), zoom(scale + 0.1));
      if ((e.ctrlKey || e.metaKey) && e.key === '-') return (e.preventDefault(), zoom(scale - 0.1));
      if ((e.ctrlKey || e.metaKey) && e.key === '0') return (e.preventDefault(), fitWidth());
      // Ctrl+F searches this PDF (instead of the browser's own find); F3 / Shift+F3 step through the matches
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'f') return (e.preventDefault(), openFind());
      // Ctrl+Alt+S splits the view, as in Word
      if (e.ctrlKey && e.altKey && e.code === 'KeyS') return (e.preventDefault(), doc && toggleSplit());
      if (e.key === 'F3' && findOpen) return (e.preventDefault(), goHit(hitAt + (e.shiftKey ? -1 : 1)));
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'Escape') (setSel(null), setShowTopicPanel(false), setActiveAnn(null), setPlacingNote(false));
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  const sortedAnns = [...annotations].sort((a, b) => a.page - b.page || (a.rects[0]?.y ?? 0) - (b.rects[0]?.y ?? 0));

  // ---- table of contents: the PDF's own until edited, then the paper's copy (synced with the library) ----
  // edits come quickly (add, Tab, Enter): each works on the latest list kept here, not on the one the
  // database last handed back, so a save in flight is never overwritten by the next edit
  const tocDb: OutlineEntry[] = paper?.outline ?? pdfOutline;
  const tocRef = useRef<OutlineEntry[]>(tocDb);
  const tocSeen = useRef(tocDb);
  const tocPending = useRef(0);
  const [, tocBump] = useState(0);
  if (tocDb !== tocSeen.current && !tocPending.current) (tocSeen.current = tocDb), (tocRef.current = tocDb);
  const toc = tocRef.current;
  const [folds, setFolds] = useState(() => loadFolds(paperId));
  const fold = (change: (s: Set<string>) => void) =>
    setFolds((s) => {
      const n = new Set(s);
      change(n);
      saveFolds(paperId, n);
      return n;
    });
  const isFolded = (i: number) => hasKids(toc, i) && folds.has(foldKey(toc[i]));
  /** an entry just added, moved or indented must be in sight */
  const showToc = (i: number) => {
    const list = tocRef.current;
    const up = ancestors(list, i).map((j) => foldKey(list[j]));
    if (up.some((k) => folds.has(k))) fold((s) => up.forEach((k) => s.delete(k)));
  };
  const saveToc = (list: OutlineEntry[]) => {
    tocRef.current = list;
    tocPending.current++;
    tocBump((x) => x + 1);
    updatePaper(paperId, { outline: list }).finally(() => tocPending.current--);
  };
  /** the entry for the page being read: the last one starting on or before it */
  const tocHere = toc.reduce((best, e, i) => (e.page && e.page <= page ? i : best), -1);
  /** a new entry goes after the last one on or before its page, at that entry's depth */
  const addTocEntry = (title: string, p: number, edit = false) => {
    const list = [...tocRef.current];
    let at = list.length;
    for (let i = list.length - 1; i >= 0; i--) if (list[i].page <= p) { at = i + 1; break; } else at = i;
    list.splice(at, 0, { title, page: p, level: levelByNumber(list.slice(0, at), title) ?? list[at - 1]?.level ?? 0 });
    saveToc(list);
    showToc(at);
    if (edit) setTocEdit({ i: at, text: title });
  };
  const changeToc = (i: number, ch: Partial<OutlineEntry> | null) => {
    const list = tocRef.current.map((e) => ({ ...e }));
    const was = foldKey(list[i]);
    if (ch) Object.assign(list[i], ch);
    else list.splice(i, 1);
    saveToc(list);
    if (folds.has(was)) fold((s) => (s.delete(was), ch && s.add(foldKey(list[i]))));
    if (ch?.level !== undefined) showToc(i);
  };
  const moveToc = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= tocRef.current.length) return;
    const list = [...tocRef.current];
    [list[i], list[j]] = [list[j], list[i]];
    saveToc(list);
    showToc(i), showToc(j);
  };
  const indentToc = (i: number, d: -1 | 1) => {
    const old = tocRef.current;
    const max = i ? old[i - 1].level + 1 : 0;
    const by = Math.max(0, Math.min(max, old[i].level + d)) - old[i].level;
    if (!by) {
      setStatus(d > 0 ? (i ? t('已经在上一项的下一级，不能再降') : t('第一项不能降级')) : t('已经是最上级'));
      setTimeout(() => setStatus(''), 2000);
      return;
    }
    // what is under the entry goes with it
    let end = i + 1;
    while (end < old.length && old[end].level > old[i].level) end++;
    const list = old.map((e, j) => (j >= i && j < end ? { ...e, level: e.level + by } : e));
    saveToc(list);
    fold((s) => {
      const was = old.slice(i, end).map((e) => s.delete(foldKey(e)));
      was.forEach((f, j) => f && s.add(foldKey(list[i + j])));
    });
    showToc(i);
  };
  const tocBox = useRef<HTMLDivElement>(null);
  const focusToc = (i: number) => requestAnimationFrame(() => tocBox.current?.querySelector<HTMLElement>(`[data-toc="${i}"]`)?.focus({ preventScroll: true }));
  const finishTocEdit = (keep: boolean) => {
    if (!tocEdit) return;
    const { i, text } = tocEdit;
    setTocEdit(null);
    if (!tocRef.current[i]) return;
    if (!text.trim()) return tocRef.current[i].title ? undefined : changeToc(i, null); // a new entry left empty goes away
    const e = tocRef.current[i];
    // a new entry takes its level from its number, unless Tab already set one
    const level = !e.title && e.level === (tocRef.current[i - 1]?.level ?? 0) ? levelByNumber(tocRef.current.slice(0, i), text) : undefined;
    if (keep && text.trim() !== e.title) changeToc(i, { title: text.trim(), ...(level === undefined ? {} : { level }) });
    else if (!keep && !tocRef.current[i].title) changeToc(i, null);
  };
  const tocMenu = (e: React.MouseEvent, i: number) =>
    showMenu(e, [
      { label: t('重命名'), onClick: () => setTocEdit({ i, text: tocRef.current[i].title }) },
      { label: t('设为当前页（第 {p} 页）', { p: page }), onClick: () => changeToc(i, { page }) },
      { label: t('降一级（Tab）'), onClick: () => indentToc(i, 1), disabled: !i || tocRef.current[i].level > tocRef.current[i - 1].level },
      { label: t('升一级（Shift+Tab）'), onClick: () => indentToc(i, -1), disabled: !tocRef.current[i].level },
      { label: t('上移'), onClick: () => moveToc(i, -1), disabled: !i },
      { label: t('下移'), onClick: () => moveToc(i, 1), disabled: i === tocRef.current.length - 1 },
      { label: t('在第 {p} 页添加目录项', { p: page }), onClick: () => addTocEntry('', page, true) },
      { divider: true, label: '' },
      { label: t('删除'), danger: true, onClick: () => changeToc(i, null) },
    ]);
  const renderToc = () => {
    const parents = toc.map((_, i) => i).filter((i) => hasKids(toc, i));
    const hidden = toc.map((_, i) => ancestors(toc, i).some(isFolded));
    // the page being read lies in a folded part: its folded entry is marked instead
    const here = tocHere >= 0 && hidden[tocHere] ? ancestors(toc, tocHere).filter((i) => !hidden[i])[0] : tocHere;
    const byNumber = toc.length > 1 && toc.every((e) => !e.level) ? levelAll(toc) : null;
    const open = parents.some((i) => !isFolded(i));
    return (
    <div className="outline" ref={tocBox}>
      {parents.length > 0 && (
        <button className="toc-all" onClick={() => fold((s) => parents.forEach((i) => (open ? s.add(foldKey(toc[i])) : s.delete(foldKey(toc[i])))))}>
          <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} /> {open ? t('全部折叠') : t('全部展开')}
        </button>
      )}
      {toc.map((e, i) => hidden[i] ? null : (
        <div
          key={i}
          className={'outline-item' + (i === here ? ' here' : '')}
          style={{ paddingLeft: 8 + e.level * 14 }}
          title={t('点击跳转，双击改名，右键编辑；点选后按 Tab / Shift+Tab 降级、升级')}
          data-toc={i}
          tabIndex={-1}
          onKeyDown={(ev) => {
            if (ev.target !== ev.currentTarget || ev.key !== 'Tab' || ev.ctrlKey || ev.altKey) return;
            ev.preventDefault();
            indentToc(i, ev.shiftKey ? -1 : 1);
          }}
          onClick={() => e.page && scrollToPage(e.page)}
          onDoubleClick={() => setTocEdit({ i, text: e.title })}
          onContextMenu={(ev) => tocMenu(ev, i)}
        >
          {hasKids(toc, i) ? (
            <button
              className="toc-fold"
              aria-expanded={!isFolded(i)}
              title={isFolded(i) ? t('展开') : t('折叠')}
              onClick={(ev) => (ev.stopPropagation(), fold((s) => (isFolded(i) ? s.delete(foldKey(e)) : s.add(foldKey(e)))))}
              onDoubleClick={(ev) => ev.stopPropagation()}
            >
              <Icon name={isFolded(i) ? 'chevronRight' : 'chevronDown'} size={12} />
            </button>
          ) : parents.length > 0 && <span className="toc-gap" />}
          {tocEdit?.i === i ? (
            <input
              className="toc-input"
              autoFocus
              value={tocEdit.text}
              placeholder={t('目录项名称')}
              onClick={(ev) => ev.stopPropagation()}
              onChange={(ev) => setTocEdit({ i, text: ev.target.value })}
              onBlur={() => finishTocEdit(true)}
              onKeyDown={(ev) => {
                if (ev.nativeEvent.isComposing) return; // Enter and Tab belong to the Japanese or Chinese input
                if (ev.key === 'Enter') finishTocEdit(true), focusToc(i);
                else if (ev.key === 'Escape') finishTocEdit(false), focusToc(i);
                else if (ev.key === 'Tab') (ev.preventDefault(), indentToc(i, ev.shiftKey ? -1 : 1));
              }}
            />
          ) : (
            <span className="toc-title">{e.title}</span>
          )}
          {e.page > 0 && <span className="toc-page">{e.page}</span>}
        </div>
      ))}
      {!toc.length && <div className="muted small pad">{t('此 PDF 没有目录。可以自己加：翻到那一页点下面的按钮，或选中标题文字后点「设为目录」。')}</div>}
      <div className="toc-foot">
        <button className="small" onClick={() => addTocEntry('', page, true)}><Icon name="plus" size={13} /> {t('在第 {p} 页添加', { p: page })}</button>
        {byNumber && <button className="small" onClick={() => saveToc(byNumber)} title={t('按 1. / 1.1 /（1）/ ① 这样的编号分出上下级，分级后可以折叠')}>{t('按编号分级')}</button>}
        {paper?.outline && (
          <button
            className="small"
            onClick={() => updatePaper(paperId, { outline: undefined })}
            title={pdfOutline.length ? t('丢掉修改，换回 PDF 自带的目录') : t('删除自己做的目录')}
          >
            {pdfOutline.length ? t('恢复 PDF 原目录') : t('清空目录')}
          </button>
        )}
      </div>
    </div>
    );
  };

  return (
    <div className="reader" ref={rootRef} style={{ display: active ? 'flex' : 'none' }}>
      {ocrMenu && (
        <>
          <div className="ocr-shade" onMouseDown={() => setOcrMenu(null)} />
          <div className="ctx-menu" style={{ left: ocrMenu.x, top: ocrMenu.y }}>
            <div className="ctx-item" onClick={() => startOcr([page])}>{t('识别本页（第 {p} 页）', { p: page })}</div>
            <div className={'ctx-item' + (notRecognised.length ? '' : ' disabled')} onClick={() => notRecognised.length && startOcr(notRecognised)}>
              {ocrMap.size ? t('识别其余 {n} 页', { n: notRecognised.length }) : t('识别全篇（{n} 页）', { n: notRecognised.length })}
            </div>
            {ocrMap.size > 0 && (
              <>
                <div className="ctx-div" />
                <div className="ctx-item" onClick={() => startOcr(sizes.map((_, i) => i + 1))}>{t('全部重新识别')}</div>
                <div className="ctx-item danger" onClick={() => (setOcrMenu(null), clearOcr(paperId))}>{t('删除识别结果（{n} 页）', { n: ocrMap.size })}</div>
              </>
            )}
            <div className="ctx-div" />
            <div className="ocr-note">{t('在本机识别日语和英语（横排），文件不会上传。第一次使用会下载约 10 MB 识别数据。每页需要几秒；老旧或模糊的扫描可能有错字。')}</div>
          </div>
        </>
      )}
      <div className="reader-main">
        <div className="reader-toolbar">
          <button className={'icon-btn' + (left ? ' on' : '')} onClick={() => setLeft(left ? null : 'library')} title={left ? t('收起左栏') : t('展开左栏')}><Icon name="sidebarLeft" size={15} /></button>
          <div className="sep" />
          <button className="icon-btn" onClick={() => zoom(scale - 0.1)}><Icon name="minus" size={14} /></button>
          <span className="zoomv">{Math.round(scale * 100)}%</span>
          <button className="icon-btn" onClick={() => zoom(scale + 0.1)}><Icon name="plus" size={14} /></button>
          <button onClick={fitWidth}>{t('适应宽度')}</button>
          <div className="sep" />
          <input
            className="pagebox"
            value={page}
            onChange={(e) => {
              const n = parseInt(e.target.value);
              if (n >= 1 && n <= sizes.length) (setPage(n), scrollToPage(n));
            }}
          />
          <span className="muted">/ {sizes.length}</span>
          <div className="sep" />
          <button className={placingNote ? 'on' : ''} onClick={() => setPlacingNote(!placingNote)} title={t('在页面上点击放置便签')}><Icon name="note" size={14} /> {t('便签')}</button>
          <button className={findOpen ? 'on' : ''} onClick={() => (findOpen ? setFindOpen(false) : openFind())} title={t('在这篇文献的全文中搜索（Ctrl+F）')} disabled={!doc}><Icon name="search" size={14} /> {t('搜索')}</button>
          <button className={split ? 'on' : ''} onClick={toggleSplit} title={split ? t('取消上下分割（Ctrl+Alt+S）') : t('上下分割，同时看同一篇的两个地方（Ctrl+Alt+S）')} disabled={!doc}><Icon name="splitRows" size={14} /> {t('分割')}</button>
          {ocrRun ? (
            <span className="ocr-run">
              <span className="ocr-bar"><i style={{ width: `${Math.round(((ocrRun.done + (ocrRun.stage === 'read' ? ocrRun.pct : 0)) / ocrRun.total) * 100)}%` }} /></span>
              {ocrRun.stage === 'load'
                ? t('准备识别（第一次需下载识别数据）…')
                : ocrRun.total > 1
                  ? t('正在识别第 {p} 页（{d}/{n}）', { p: ocrRun.page, d: ocrRun.done, n: ocrRun.total })
                  : t('正在识别第 {p} 页…', { p: ocrRun.page })}
              <button onClick={stopOcr}>{t('停止')}</button>
            </span>
          ) : (
            <button
              className={ocrMenu ? 'on' : ''}
              title={t('扫描版 PDF 的字是图片，选不中：先在本机识别出文字（日语、英语，横排）')}
              onClick={(e) => {
                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                setOcrMenu(ocrMenu ? null : { x: r.left, y: r.bottom + 4 });
              }}
              disabled={!doc}
            >
              <Icon name="fileText" size={14} /> {t('识别文字')}
            </button>
          )}
          <span className="muted small hint">
            {scanned && !ocrMap.has(page) && !ocrRun ? t('这篇 PDF 像是扫描件，文字选不中：可以先点「识别文字」') : t('选中文字即可高亮、批注或加入主题库')}
          </span>
          <div className="spacer" />
          <button className="icon-btn" onClick={() => paper && downloadPdfs([paper])} title={t('下载 PDF')} disabled={!paper}><Icon name="download" size={15} /></button>
          <button className={'icon-btn' + (right ? ' on' : '')} onClick={() => setRight(right ? null : 'annotations')} title={right ? t('收起右栏') : t('展开右栏')}><Icon name="sidebarRight" size={15} /></button>
        </div>
        {findOpen && (
          <div className="find-bar">
            <Icon name="search" size={14} />
            <input
              ref={findInput}
              value={findQ}
              placeholder={t('在这篇文献中搜索…')}
              onChange={(e) => setFindQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.preventDefault(), goHit(hitAt + (e.shiftKey ? -1 : 1)));
                else if (e.key === 'Escape') (e.stopPropagation(), setFindOpen(false));
              }}
            />
            <span className="find-count">
              {finding ? t('搜索中… {d}/{n} 页', { d: finding.done, n: finding.total }) : normQuery(findQ) ? (hits.length ? `${Math.min(hitAt, hits.length - 1) + 1} / ${hits.length}` : t('没有找到')) : ''}
            </span>
            <button className="icon-btn" disabled={!hits.length} onClick={() => goHit(hitAt - 1)} title={t('上一个（Shift+Enter）')}>↑</button>
            <button className="icon-btn" disabled={!hits.length} onClick={() => goHit(hitAt + 1)} title={t('下一个（Enter）')}>↓</button>
            <button className="icon-btn" onClick={() => setFindOpen(false)} title={t('关闭（Esc）')}><Icon name="x" size={13} /></button>
          </div>
        )}
        <div className="reader-body">
          {left && (
            <aside className="reader-side left">
              <PanelResizer storageKey="rr.w.readerLeft" edge="right" min={200} max={520} />
              <div className="seg side-tabs">
                <button className={left === 'library' ? 'on' : ''} onClick={() => setLeft('library')}>{t('文献')}</button>
                <button className={left === 'outline' ? 'on' : ''} onClick={() => setLeft('outline')}>{t('目录')}</button>
              </div>
              {left === 'library' ? (
                <ReaderNav currentId={paperId} />
              ) : (
                renderToc()
              )}
            </aside>
          )}
          <div className="pages-split" ref={splitRef}>
          {(split ? [0, 1] : [0]).map((pane) => (
          <Fragment key={pane}>
          {pane === 1 && (
            <div className={'split-bar ' + (cur ? 'down' : 'up')} onPointerDown={dragSplit} onDoubleClick={() => closeSplit()} title={t('拖动调整上下比例，双击取消分割')}>
              <button className="icon-btn" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onClick={() => closeSplit()} title={t('取消分割')}><Icon name="x" size={11} /></button>
            </div>
          )}
          <div
            className={'pages' + (split && cur === pane ? ' cur' : '')}
            ref={pane ? pane1 : pane0}
            style={split ? { flexGrow: pane ? 1 - ratio : ratio } : undefined}
            onPointerDownCapture={() => activate(pane)}
            onScroll={() => onScroll(pane)}
            onMouseUp={(e) => onMouseUp(e, pane)}
          >
            {error && <div className="empty-big"><p>{error}</p></div>}
            {!doc && !error && <div className="empty-big"><p>{t('加载中…')}</p></div>}
            {doc &&
              sizes.map((s, i) => (
                <PdfPage
                  key={i}
                  doc={doc}
                  num={i + 1}
                  size={s}
                  scale={scales[pane]}
                  annotations={annotations.filter((a) => a.page === i + 1)}
                  flashId={flashId}
                  placingNote={placingNote}
                  ocr={ocrMap.get(i + 1)}
                  marks={marksByPage.get(i + 1)}
                  onPlaceNote={async (pg, x, y) => {
                    setPlacingNote(false);
                    primeKeyboard();
                    void writeNote((await addAnnotation({ paperId, page: pg, kind: 'note', rects: [{ x, y, w: 0, h: 0 }], text: '', color: '#fde047', note: '' })).id, true);
                  }}
                />
              ))}

            {sel?.pane === pane && !showTopicPanel && (
              <FitPop className="sel-toolbar" x={sel.x} y={sel.y} top={sel.top} scroller={pane ? pane1 : pane0} onMouseUp={(e) => e.stopPropagation()} onMouseDown={(e) => e.preventDefault()}>
                {HL_COLORS.map((c) => (
                  <span key={c} className="swatch mark" style={{ background: markWash(c), color: markInk(c) }} title={t('高亮') + ' · ' + t(markName(c))} onClick={() => highlight(c)} />
                ))}
                <button
                  onClick={async () => {
                    primeKeyboard();
                    const a = await highlight(HL_COLORS[0]);
                    if (a) writeNote(a.id);
                  }}
                >
                  {t('批注')}
                </button>
                <button className="primary" onClick={() => setShowTopicPanel(true)}>
                  <Icon name="layers" size={14} /> {t('加入主题库')}
                </button>
                <button
                  title={t('把选中的句子作为一条放进卡片，并从这篇论文的来源卡片连过去')}
                  onClick={() => {
                    setQDraft({ excerpt: sel.text, page: sel.page, nonce: Date.now() });
                    setRight('questions');
                    setSel(null);
                    window.getSelection()?.removeAllRanges();
                  }}
                >
                  <Icon name="network" size={14} /> {t('加入卡片')}
                </button>
                <button
                  title={t('把选中的文字作为一个目录项，指向这一页')}
                  onClick={() => {
                    addTocEntry(sel.text.replace(/\s+/g, ' ').trim().slice(0, 120), sel.page);
                    setLeft('outline');
                    setSel(null);
                    window.getSelection()?.removeAllRanges();
                  }}
                >
                  {t('设为目录')}
                </button>
                <button onClick={() => (navigator.clipboard.writeText(sel.text), setSel(null))}>{t('复制')}</button>
              </FitPop>
            )}
            {sel?.pane === pane && showTopicPanel && (
              <FitPop className="topic-pop" x={sel.x} y={sel.y} top={sel.top} scroller={pane ? pane1 : pane0} onMouseUp={(e) => e.stopPropagation()}>
                <AddToTopic text={sel.text} onCancel={() => (setShowTopicPanel(false), setSel(null))} onDone={addSelToTopic} />
              </FitPop>
            )}
            {activeAnn?.pane === pane && (
              <FitPop className="ann-pop" x={activeAnn.x} y={activeAnn.y} scroller={pane ? pane1 : pane0} onMouseUp={(e) => e.stopPropagation()}>
                {activeAnn.ann.kind === 'highlight' && (
                  <div className="row gap">
                    {HL_COLORS.map((c) => (
                      <span key={c} className={'swatch mark' + (activeAnn.ann.color === c ? ' on' : '')} style={{ background: markWash(c), color: markInk(c) }} title={t(markName(c))} onClick={() => (db.annotations.update(activeAnn.ann.id, { color: c }), setActiveAnn(null))} />
                    ))}
                  </div>
                )}
                {activeAnn.ann.note && <div className="ann-note">{activeAnn.ann.note}</div>}
                {topicNamesFor(activeAnn.ann).length > 0 && <div className="small muted">{t('主题库：')}{topicNamesFor(activeAnn.ann).join(t('、'))}</div>}
                <div className="row gap">
                  {(activeAnn.ann.text || activeAnn.ann.note) && (
                    // a highlight: its sentence; a sticky note: what is written on it
                    <button
                      onClick={async () => {
                        const v = activeAnn.ann.text || activeAnn.ann.note;
                        setActiveAnn(null);
                        const ok = await navigator.clipboard.writeText(v).then(() => true, () => false);
                        setStatus(ok ? t('已复制') : t('复制失败，请再试一次'));
                        setTimeout(() => setStatus(''), 1500);
                      }}
                    >
                      {t('复制')}
                    </button>
                  )}
                  <button
                    onClick={() => (primeKeyboard(), writeNote(activeAnn.ann.id))}
                  >
                    {t('编辑批注')}
                  </button>
                  <button className="danger" onClick={() => (deleteAnnotation(activeAnn.ann.id), setActiveAnn(null))}>{t('删除')}</button>
                </div>
              </FitPop>
            )}
          </div>
          </Fragment>
          ))}
          </div>
          {right && (
            <aside className="reader-side right">
              <PanelResizer storageKey="rr.w.readerRight" edge="left" min={260} max={720} />
              <div className="seg side-tabs">
                <button className={right === 'annotations' ? 'on' : ''} onClick={() => setRight('annotations')}>{t('批注')} {annotations.length}</button>
                <button className={right === 'questions' ? 'on' : ''} onClick={() => setRight('questions')}>{t('卡片')} {qLinkCount || ''}</button>
                <button className={right === 'details' ? 'on' : ''} onClick={() => setRight('details')}>{t('详情')}</button>
              </div>
          {right === 'annotations' && (
            <div className="ann-panel">
              {!sortedAnns.length && <div className="muted small pad">{t('选中 PDF 中的文字即可高亮。加入主题库的句子下方会有一条细线。')}</div>}
              {sortedAnns.map((a) => (
                <div
                  key={a.id}
                  className="ann-card"
                  style={{ borderLeftColor: markInk(a.color) }}
                  onClick={() => {
                    scrollToPage(a.page, a.rects[0]?.y ?? 0);
                    setFlashId(a.id);
                    setTimeout(() => setFlashId(undefined), 2000);
                  }}
                >
                  <div className="ann-meta">
                    p.{a.page} {a.kind === 'note' ? t('· 便签') : ''} {topicNamesFor(a).length > 0 && <span className="ann-topic" title={topicNamesFor(a).join(t('、'))}><Icon name="layers" size={11} /> {topicNamesFor(a).join(t('、'))}</span>}
                  </div>
                  {a.text && <div className="ann-text">{a.text}</div>}
                  {editNote?.id === a.id ? (
                    <NoteEdit
                      key={editNote.n}
                      value={editNote.value}
                      onSave={(note) => void db.annotations.update(a.id, { note })}
                      onDone={(note) => {
                        if (editNote.fresh && !note) void deleteAnnotation(a.id);
                        setEditNote((cur) => (cur?.n === editNote.n ? null : cur));
                      }}
                    />
                  ) : a.note ? (
                    <div className="ann-note edit" title={t('点击编辑批注')} onClick={(e) => (e.stopPropagation(), writeNote(a.id))}>{a.note}</div>
                  ) : (
                    <button className="ann-add" onClick={(e) => (e.stopPropagation(), writeNote(a.id))}>{t('＋ 写批注')}</button>
                  )}
                </div>
              ))}
            </div>
          )}
          {right === 'details' && paper && <PaperDetails paper={paper} inReader />}
          {right === 'questions' && <div className="pq-scroll"><PaperCards paperId={paperId} draft={qDraft} onJump={(pg) => scrollToPage(pg, 0)} /></div>}
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}
