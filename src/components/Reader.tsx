import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { db, type Annotation, type NRect } from '../db';
import { addAnnotation, addExcerptToTopic, deleteAnnotation, PALETTE, updatePaper } from '../lib/actions';
import { loadPdf, pdfjs } from '../lib/pdf';
import { readPdf } from '../lib/storage';
import PanelResizer from './PanelResizer';
import ReaderNav from './ReaderNav';
import { askForm, useStore } from '../store';

async function askNote(title: string, value = '') {
  const r = await askForm(title, [{ key: 'v', label: '', value, type: 'textarea' }]);
  return r ? r.v.trim() : null;
}
import AddToTopic from './AddToTopic';
import PaperDetails from './PaperDetails';
import PaperCards, { type CardDraft } from './PaperCards';
import { sourceIdFor } from '../lib/cards';
import Icon from './Icon';
import { t } from '../i18n';

const HL_COLORS = PALETTE.slice(0, 5);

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
}: {
  doc: PDFDocumentProxy;
  num: number;
  size: PageSize;
  scale: number;
  annotations: Annotation[];
  flashId?: string;
  placingNote: boolean;
  onPlaceNote: (page: number, x: number, y: number) => void;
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
      textLayer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: tdiv, viewport });
      await textLayer.render();
      const end = document.createElement('div');
      end.className = 'endOfContent';
      tdiv.appendChild(end);
    })();
    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayer?.cancel();
    };
  }, [visible, scale, doc, num, dpr, size.w, size.h]);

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
            a.rects.map((r, i) => (
              <div
                key={a.id + i}
                className={'hl' + (flashId === a.id ? ' flash' : '') + (a.topicItemIds?.length ? ' in-topic' : '')}
                data-ann={a.id}
                style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%`, background: a.color }}
              />
            ))
          ),
        )}
      </div>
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

function cleanText(s: string) {
  return s.replace(/-\s*\n\s*/g, '').replace(/\s+/g, ' ').trim();
}

interface Sel {
  page: number;
  rects: NRect[];
  text: string;
  x: number;
  y: number;
}

export default function Reader({ paperId, active }: { paperId: string; active: boolean }) {
  const paper = useLiveQuery(() => db.papers.get(paperId), [paperId]);
  const annotations = useLiveQuery(() => db.annotations.where('paperId').equals(paperId).toArray(), [paperId]) ?? [];
  const topicItems = useLiveQuery(() => db.topicItems.where('paperId').equals(paperId).toArray(), [paperId]) ?? [];
  const topics = useLiveQuery(() => db.topics.toArray(), []) ?? [];
  const jump = useStore((s) => s.jump);
  const setStatus = useStore((s) => s.setStatus);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<PageSize[]>([]);
  const [error, setError] = useState('');
  const [scale, setScale] = useState(() => Number(localStorage.getItem('rr.scale')) || 1.3);
  const [page, setPage] = useState(1);
  const [sel, setSel] = useState<Sel | null>(null);
  const [showTopicPanel, setShowTopicPanel] = useState(false);
  const [activeAnn, setActiveAnn] = useState<{ ann: Annotation; x: number; y: number } | null>(null);
  const [flashId, setFlashId] = useState<string>();
  // left column: library tree or PDF outline; right column: annotations or details. Both remembered.
  const [left, setLeftState] = useState<'library' | 'outline' | null>(() => (localStorage.getItem('rr.readerLeft') ?? 'library') as never || null);
  const [qDraft, setQDraft] = useState<CardDraft | null>(null);
  const qLinkCount = useLiveQuery(() => db.cardLinks.where('from').equals(sourceIdFor(paperId)).count(), [paperId]) ?? 0;
  const [right, setRightState] = useState<'annotations' | 'details' | 'questions' | null>(() => (localStorage.getItem('rr.readerRight') ?? 'annotations') as never || null);
  const setLeft = (v: typeof left) => (localStorage.setItem('rr.readerLeft', v ?? ''), setLeftState(v));
  const setRight = (v: typeof right) => (localStorage.setItem('rr.readerRight', v ?? ''), setRightState(v));
  const [placingNote, setPlacingNote] = useState(false);
  const [outline, setOutline] = useState<{ title: string; dest: unknown; items: unknown[] }[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);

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
        setOutline(((await d.getOutline()) ?? []) as never);
        updatePaper(paperId, { lastOpenedAt: Date.now() });
      } catch (e) {
        setError(t('PDF 加载失败：') + (e as Error).message);
      }
    })();
    return () => {
      d?.destroy();
    };
  }, [paperId]);

  useEffect(() => localStorage.setItem('rr.scale', String(scale)), [scale]);

  const scrollToPage = useCallback(
    (n: number, yFrac = 0) => {
      const el = scrollRef.current?.querySelector<HTMLElement>(`[data-page="${n}"]`);
      if (el && scrollRef.current) scrollRef.current.scrollTop = el.offsetTop - 12 + yFrac * el.offsetHeight - (yFrac ? 120 : 0);
    },
    [],
  );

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
  const fitWidth = () => {
    const el = scrollRef.current;
    if (el && sizes[0]) zoom((el.clientWidth - 48) / sizes[0].w);
  };

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const pages = el.querySelectorAll<HTMLElement>('[data-page]');
    const mid = el.scrollTop + el.clientHeight / 3;
    for (const p of pages) {
      if (p.offsetTop + p.offsetHeight > mid) {
        setPage(Number(p.dataset.page));
        break;
      }
    }
  };

  const onMouseUp = (e: React.MouseEvent) => {
    if (showTopicPanel || placingNote) return;
    const s = window.getSelection();
    if (s && !s.isCollapsed && s.rangeCount) {
      const range = s.getRangeAt(0);
      const startEl = (range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement)?.closest<HTMLElement>('[data-page]');
      if (!startEl) return;
      const pr = startEl.getBoundingClientRect();
      const rects = [...range.getClientRects()]
        .filter((r) => r.top >= pr.top - 2 && r.bottom <= pr.bottom + 2)
        .map((r) => ({ x: (r.left - pr.left) / pr.width, y: (r.top - pr.top) / pr.height, w: r.width / pr.width, h: r.height / pr.height }));
      const text = cleanText(s.toString());
      if (!text || !rects.length) return;
      const host = scrollRef.current!.getBoundingClientRect();
      setSel({ page: Number(startEl.dataset.page), rects: mergeRects(rects), text, x: e.clientX - host.left, y: e.clientY - host.top + scrollRef.current!.scrollTop });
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
    const host = scrollRef.current!.getBoundingClientRect();
    setSel(null);
    setActiveAnn(hit ? { ann: hit, x: e.clientX - host.left, y: e.clientY - host.top + scrollRef.current!.scrollTop } : null);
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
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'Escape') (setSel(null), setShowTopicPanel(false), setActiveAnn(null), setPlacingNote(false));
      if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) (e.preventDefault(), zoom(scale + 0.1));
      if ((e.ctrlKey || e.metaKey) && e.key === '-') (e.preventDefault(), zoom(scale - 0.1));
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  const sortedAnns = [...annotations].sort((a, b) => a.page - b.page || (a.rects[0]?.y ?? 0) - (b.rects[0]?.y ?? 0));

  const renderOutline = (items: { title: string; dest: unknown; items: unknown[] }[], depth = 0): JSX.Element[] =>
    items.map((it, i) => (
      <div key={depth + '-' + i}>
        <div
          className="outline-item"
          style={{ paddingLeft: 8 + depth * 12 }}
          onClick={async () => {
            if (!doc) return;
            let dest = it.dest as unknown[] | string | null;
            if (typeof dest === 'string') dest = await doc.getDestination(dest);
            if (!Array.isArray(dest)) return;
            const idx = await doc.getPageIndex(dest[0] as never);
            scrollToPage(idx + 1);
          }}
        >
          {it.title}
        </div>
        {renderOutline((it.items ?? []) as never, depth + 1)}
      </div>
    ));

  return (
    <div className="reader" style={{ display: active ? 'flex' : 'none' }}>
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
          <span className="muted small hint">{t('选中文字即可高亮、批注或加入主题库')}</span>
          <div className="spacer" />
          <button className={'icon-btn' + (right ? ' on' : '')} onClick={() => setRight(right ? null : 'annotations')} title={right ? t('收起右栏') : t('展开右栏')}><Icon name="sidebarRight" size={15} /></button>
        </div>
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
                <div className="outline">{outline.length ? renderOutline(outline) : <div className="muted small pad">{t('此 PDF 没有目录')}</div>}</div>
              )}
            </aside>
          )}
          <div className="pages" ref={scrollRef} onScroll={onScroll} onMouseUp={onMouseUp}>
            {error && <div className="empty-big"><p>{error}</p></div>}
            {!doc && !error && <div className="empty-big"><p>{t('加载中…')}</p></div>}
            {doc &&
              sizes.map((s, i) => (
                <PdfPage
                  key={i}
                  doc={doc}
                  num={i + 1}
                  size={s}
                  scale={scale}
                  annotations={annotations.filter((a) => a.page === i + 1)}
                  flashId={flashId}
                  placingNote={placingNote}
                  onPlaceNote={async (pg, x, y) => {
                    setPlacingNote(false);
                    const note = await askNote(t('便签内容'));
                    if (note) await addAnnotation({ paperId, page: pg, kind: 'note', rects: [{ x, y, w: 0, h: 0 }], text: '', color: '#fde047', note });
                  }}
                />
              ))}

            {sel && !showTopicPanel && (
              <div className="sel-toolbar" style={{ left: sel.x, top: sel.y + 12 }} onMouseUp={(e) => e.stopPropagation()} onMouseDown={(e) => e.preventDefault()}>
                {HL_COLORS.map((c) => (
                  <span key={c} className="swatch" style={{ background: c }} title={t('高亮')} onClick={() => highlight(c)} />
                ))}
                <button
                  onClick={async () => {
                    const note = await askNote(t('批注内容'));
                    if (note !== null) await highlight(HL_COLORS[0], note);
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
                <button onClick={() => (navigator.clipboard.writeText(sel.text), setSel(null))}>{t('复制')}</button>
              </div>
            )}
            {sel && showTopicPanel && (
              <div className="topic-pop" style={{ left: Math.min(sel.x, (scrollRef.current?.clientWidth ?? 800) - 360), top: sel.y + 12 }} onMouseUp={(e) => e.stopPropagation()}>
                <AddToTopic text={sel.text} onCancel={() => (setShowTopicPanel(false), setSel(null))} onDone={addSelToTopic} />
              </div>
            )}
            {activeAnn && (
              <div className="ann-pop" style={{ left: activeAnn.x, top: activeAnn.y + 10 }} onMouseUp={(e) => e.stopPropagation()}>
                {activeAnn.ann.kind === 'highlight' && (
                  <div className="row gap">
                    {HL_COLORS.map((c) => (
                      <span key={c} className="swatch" style={{ background: c }} onClick={() => (db.annotations.update(activeAnn.ann.id, { color: c }), setActiveAnn(null))} />
                    ))}
                  </div>
                )}
                {activeAnn.ann.note && <div className="ann-note">{activeAnn.ann.note}</div>}
                {topicNamesFor(activeAnn.ann).length > 0 && <div className="small muted">{t('主题库：')}{topicNamesFor(activeAnn.ann).join(t('、'))}</div>}
                <div className="row gap">
                  <button
                    onClick={async () => {
                      const a = activeAnn.ann;
                      setActiveAnn(null);
                      const note = await askNote(t('编辑批注'), a.note);
                      if (note !== null) db.annotations.update(a.id, { note });
                    }}
                  >
                    {t('编辑批注')}
                  </button>
                  <button className="danger" onClick={() => (deleteAnnotation(activeAnn.ann.id), setActiveAnn(null))}>{t('删除')}</button>
                </div>
              </div>
            )}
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
                  style={{ borderLeftColor: a.color }}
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
                  {a.note && <div className="ann-note">{a.note}</div>}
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
