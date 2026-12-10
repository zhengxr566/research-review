import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { db, type Card, type CardKind, type CardLink, type Paper } from '../db';
import { addRow, CARD_W, createCard, freeSpot, deleteLink, deleteRow, GRID, KINDS, kindLabel, laneDefault, linkCards, placeCard, removeFromBoard, snap, updateCard, updateLink, updateRow } from '../lib/cards';
import { savePositions } from '../lib/board';
import { askText, useMenu, useStore, type MenuItem } from '../store';
import { t } from '../i18n';

export const DT_CARD = 'application/x-rr-card';

const HEAD = 40;
const ROW = 30;
const INFO = 36; // paper line on source cards
const BULLET = 22;
const MIN_H: Record<CardKind, number> = { source: 160, concept: 100, output: 160 };

interface Box {
  id: string;
  card: Card;
  x: number;
  y: number;
  w: number;
  h: number;
  bullets: CardLink[]; // output cards: incoming connections, listed as bullets
}
interface Pt {
  x: number;
  y: number;
}

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

/** the green / red / white line styles of the source → understanding → output flow */
function styleOf(l: CardLink, from: Card, to: Card) {
  if (from.kind === 'source') return l.tone === 'refutes' ? { c: '#e0605a', w: 1.5, dash: '6 5', m: 'red' } : { c: '#4fae6c', w: 1.5, dash: '6 5', m: 'green' };
  if (to.kind === 'output') return { c: '#d6d6d6', w: 1.5, dash: '8 6', m: 'white' };
  if (from.kind === 'concept' && to.kind === 'concept') return l.tone === 'refutes' ? { c: '#e0605a', w: 2.6, m: 'redBig' } : { c: '#ececec', w: 2.6, m: 'whiteBig' };
  return { c: '#9a9aa2', w: 1.5, dash: '6 5', m: 'gray' };
}

/**
 * Card network on a grid: source → understanding → output lanes, cards snap to the grid,
 * connections are drawn as right-angled lines into the exact row they feed.
 */
export default function GridBoard({
  netId,
  cards,
  links,
  paperMap,
  selected,
  onSelect,
  onOpenPdf,
  focusNonce,
  filter,
}: {
  netId: string;
  cards: Map<string, Card>;
  links: CardLink[];
  paperMap: Map<string, Paper>;
  selected: string | null;
  onSelect: (cardId: string | null) => void;
  onOpenPdf: (paperId: string, page?: number) => void;
  focusNonce: number;
  filter: string;
}) {
  const showMenu = useMenu((s) => s.show);
  const setStatus = useStore((s) => s.setStatus);
  const placed = useLiveQuery(() => db.boardCards.where('netId').equals(netId).toArray(), [netId]);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ x: 60, y: 60, k: 1 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const [dragPos, setDragPos] = useState<{ id: string; x: number; y: number } | null>(null);
  const [editing, setEditing] = useState<{ card: string; row?: string } | null>(null);
  const [selLink, setSelLink] = useState<string | null>(null);
  const [connect, setConnect] = useState<{ from: string; fromRow?: string; a: Pt; b: Pt } | null>(null);
  const [dropHint, setDropHint] = useState(false);

  // ---- geometry: every size is fixed, so lines can point at single rows ----
  const boxes = useMemo(() => {
    const out = new Map<string, Box>();
    for (const b of placed ?? []) {
      if (!b.ref.startsWith('c:')) continue;
      const card = cards.get(b.ref.slice(2));
      if (!card) continue;
      const bullets = card.kind === 'output' ? links.filter((l) => l.to === card.id && cards.has(l.from)).sort((a, b) => a.createdAt - b.createdAt) : [];
      const info = card.kind === 'source' && card.paperId ? INFO : 0;
      const body = card.kind === 'output' ? 10 + bullets.length * BULLET + 10 + card.rows.length * ROW : info + (card.rows.length + 1) * ROW + 8;
      const h = Math.ceil(Math.max(MIN_H[card.kind], HEAD + body) / GRID) * GRID;
      const p = dragPos?.id === card.id ? dragPos : b;
      out.set(card.id, { id: card.id, card, x: p.x, y: p.y, w: CARD_W[card.kind], h, bullets });
    }
    return out;
  }, [placed, cards, links, dragPos]);

  const rowY = (b: Box, rowId?: string) => {
    if (!rowId) return null;
    const i = b.card.rows.findIndex((r) => r.id === rowId);
    if (i < 0) return null;
    const base = b.card.kind === 'output' ? HEAD + 10 + b.bullets.length * BULLET + 10 : HEAD + (b.card.kind === 'source' && b.card.paperId ? INFO : 0);
    return b.y + base + i * ROW + ROW / 2;
  };

  // lanes: where the source / understanding / output columns are
  const lanes = useMemo(() => {
    const all = [...boxes.values()];
    const top = all.length ? Math.min(...all.map((b) => b.y)) : 0;
    const xs = Object.fromEntries(KINDS.map((k) => {
      const of = all.filter((b) => b.card.kind === k);
      return [k, of.length ? Math.min(...of.map((b) => b.x)) : laneDefault(k)];
    })) as Record<CardKind, number>;
    return { top: top - 120, xs };
  }, [boxes]);
  const laneAt = (x: number): CardKind => KINDS.reduce((best, k) => (Math.abs(lanes.xs[k] + CARD_W[k] / 2 - x) < Math.abs(lanes.xs[best] + CARD_W[best] / 2 - x) ? k : best), 'concept' as CardKind);

  // ---- view ----
  const fit = () => {
    const el = wrapRef.current;
    const bs = [...boxes.values()];
    if (!el || !bs.length) return;
    const minX = Math.min(...bs.map((b) => b.x)) - 40,
      minY = lanes.top - 20,
      maxX = Math.max(...bs.map((b) => b.x + b.w)) + 40,
      maxY = Math.max(...bs.map((b) => b.y + b.h)) + 40;
    const k = Math.min(1, Math.max(0.2, Math.min(el.clientWidth / (maxX - minX), el.clientHeight / (maxY - minY))));
    setView({ k, x: (el.clientWidth - (maxX - minX) * k) / 2 - minX * k, y: Math.max(10, (el.clientHeight - (maxY - minY) * k) / 2) - minY * k });
  };
  const fitted = useRef<string | null>(null);
  useEffect(() => {
    if (!placed || fitted.current === netId) return;
    fitted.current = netId;
    requestAnimationFrame(fit);
  }, [placed, netId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const b = selected ? boxes.get(selected) : null;
    const el = wrapRef.current;
    if (!b || !el) return;
    const v = viewRef.current;
    const sx = b.x * v.k + v.x,
      sy = b.y * v.k + v.y;
    if (sx > 20 && sy > 20 && sx + b.w * v.k < el.clientWidth - 20 && sy + Math.min(b.h, 300) * v.k < el.clientHeight - 20) return;
    const k = Math.max(v.k, 0.6);
    setView({ k, x: el.clientWidth / 2 - (b.x + b.w / 2) * k, y: el.clientHeight / 3 - b.y * k });
  }, [selected, focusNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const toWorld = (cx: number, cy: number) => {
    const r = wrapRef.current!.getBoundingClientRect();
    const v = viewRef.current;
    return { x: (cx - r.left - v.x) / v.k, y: (cy - r.top - v.y) / v.k };
  };
  const zoomAt = (k: number, mx: number, my: number) => {
    const v = viewRef.current;
    k = Math.min(2, Math.max(0.15, k));
    setView({ k, x: mx - ((mx - v.x) / v.k) * k, y: my - ((my - v.y) / v.k) * k });
  };
  const zoomCenter = (f: number) => zoomAt(view.k * f, (wrapRef.current?.clientWidth ?? 0) / 2, (wrapRef.current?.clientHeight ?? 0) / 2);
  useLayoutEffect(() => {
    const el = wrapRef.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoomAt(viewRef.current.k * Math.exp(-e.deltaY * 0.004), e.clientX - r.left, e.clientY - r.top);
      else setView((v) => ({ ...v, x: v.x - (e.shiftKey ? e.deltaY : e.deltaX), y: v.y - (e.shiftKey ? 0 : e.deltaY) }));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const track = (e: React.PointerEvent, move: (ev: PointerEvent) => void, up: (ev: PointerEvent, moved: boolean) => void) => {
    const sx = e.clientX,
      sy = e.clientY;
    let moved = false;
    const mv = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 3) moved = true;
      if (moved) move(ev);
    };
    const u = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', u);
      up(ev, moved);
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', u);
  };
  const isUi = (el: EventTarget) => !!(el as HTMLElement).closest('.gb-card, .gb-lane, .gb-tools, .gb-zoom, .gb-hit, .gb-tag');

  const bgDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || isUi(e.target)) return;
    wrapRef.current?.focus({ preventScroll: true });
    const v0 = viewRef.current;
    track(
      e,
      (ev) => setView((v) => ({ ...v, x: v0.x + ev.clientX - e.clientX, y: v0.y + ev.clientY - e.clientY })),
      (_ev, moved) => !moved && (onSelect(null), setSelLink(null)),
    );
  };

  const newCardAt = async (kind: CardKind, x: number, y: number, from?: { id: string; row?: string }) => {
    const id = await createCard(kind);
    await placeCard(netId, id, x, y);
    if (from) await linkCards(from.id, id, { fromRow: from.row });
    onSelect(id);
    setEditing({ card: id });
    return id;
  };
  const bgDouble = (e: React.MouseEvent) => {
    if (isUi(e.target)) return;
    const w = toWorld(e.clientX, e.clientY);
    const kind = laneAt(w.x);
    newCardAt(kind, w.x - CARD_W[kind] / 2, w.y - 20);
  };

  const cardDown = (e: React.PointerEvent, b: Box) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('textarea, input, button, .gb-handle')) return;
    e.stopPropagation();
    wrapRef.current?.focus({ preventScroll: true });
    if (selected !== b.id) onSelect(b.id);
    setSelLink(null);
    const k = viewRef.current.k;
    let last = { x: b.x, y: b.y };
    track(
      e,
      (ev) => {
        last = { x: snap(b.x + (ev.clientX - e.clientX) / k), y: snap(b.y + (ev.clientY - e.clientY) / k) };
        setDragPos({ id: b.id, ...last });
      },
      async (_ev, moved) => {
        if (moved) await savePositions(netId, [{ ref: 'c:' + b.id, ...last }]);
        setDragPos(null);
      },
    );
  };

  const handleDown = (e: React.PointerEvent, from: string, fromRow?: string) => {
    e.stopPropagation();
    e.preventDefault();
    const a = toWorld(e.clientX, e.clientY);
    setConnect({ from, fromRow, a, b: a });
    track(
      e,
      (ev) => setConnect({ from, fromRow, a, b: toWorld(ev.clientX, ev.clientY) }),
      async (ev, moved) => {
        setConnect(null);
        if (!moved) return;
        const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
        const to = el?.closest<HTMLElement>('[data-card]')?.dataset.card;
        const toRow = el?.closest<HTMLElement>('[data-row]')?.dataset.row;
        if (to && to !== from) {
          const src = cards.get(from),
            dst = cards.get(to);
          await linkCards(from, to, { fromRow, toRow: dst?.kind === 'output' ? undefined : toRow });
          if (src?.kind === 'output') (setStatus(t('提示：输出卡片一般是连线的终点')), setTimeout(() => setStatus(''), 2500));
        } else if (!to) {
          const w = toWorld(ev.clientX, ev.clientY);
          const src = cards.get(from);
          const kind = laneAt(w.x) === 'source' ? (src?.kind === 'source' ? 'concept' : 'concept') : laneAt(w.x);
          await newCardAt(kind, w.x, w.y - 20, { id: from, row: fromRow });
        }
      },
    );
  };

  // ---- drop cards from the dataset table ----
  const onDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer.types.includes(DT_CARD)) (e.preventDefault(), setDropHint(true));
  };
  const onDrop = async (e: React.DragEvent) => {
    setDropHint(false);
    const id = e.dataTransfer.getData(DT_CARD);
    if (!id || !cards.has(id)) return;
    e.preventDefault();
    const w = toWorld(e.clientX, e.clientY);
    await placeCard(netId, id, w.x - 40, w.y - 20);
    onSelect(id);
  };

  // ---- menus ----
  const cardMenu = (e: React.MouseEvent, b: Box) => {
    e.preventDefault();
    e.stopPropagation();
    onSelect(b.id);
    const c = b.card;
    const items: MenuItem[] = [
      { label: t('编辑标题'), onClick: () => setEditing({ card: c.id }) },
      ...(c.kind !== 'output' ? [{ label: t('添加条目'), onClick: async () => setEditing({ card: c.id, row: await addRow(c.id) }) }] : []),
      { label: t('类型'), submenu: KINDS.map((k) => ({ label: (c.kind === k ? '✓ ' : '　') + kindLabel(k), onClick: () => updateCard(c.id, { kind: k }) })) },
      ...(c.paperId && paperMap.get(c.paperId)?.hasFile ? [{ label: t('阅读 PDF'), onClick: () => onOpenPdf(c.paperId!) }] : []),
      { divider: true, label: '' },
      { label: t('从这个网络移除（卡片保留在数据集）'), onClick: () => (removeFromBoard(netId, c.id), onSelect(null)) },
    ];
    showMenu(e, items);
  };
  const rowMenu = (e: React.MouseEvent, c: Card, rowId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const r = c.rows.find((x) => x.id === rowId);
    const src = c.kind === 'source' ? c : links.filter((l) => l.to === c.id && l.toRow === rowId).map((l) => cards.get(l.from)).find((x) => x?.paperId);
    showMenu(e, [
      { label: t('编辑条目'), onClick: () => setEditing({ card: c.id, row: rowId }) },
      ...(src?.paperId && paperMap.get(src.paperId)?.hasFile ? [{ label: r?.page ? t('打开 PDF 第 {p} 页', { p: r.page }) : t('阅读 PDF'), onClick: () => onOpenPdf(src.paperId!, r?.page) }] : []),
      { divider: true, label: '' },
      { label: t('删除条目'), danger: true, onClick: () => deleteRow(c.id, rowId) },
    ]);
  };
  const linkMenu = (e: React.MouseEvent, l: CardLink) => {
    e.preventDefault();
    e.stopPropagation();
    setSelLink(l.id);
    showMenu(e, [
      { label: t('编辑连线文字…'), onClick: () => editLabel(l) },
      { label: l.tone === 'refutes' ? t('取消「反驳 / 质疑」') : t('标为反驳 / 质疑（红线）'), onClick: () => updateLink(l.id, l.tone === 'refutes' ? { tone: undefined } : { tone: 'refutes' }) },
      { divider: true, label: '' },
      { label: t('删除连线'), danger: true, onClick: () => deleteLink(l.id) },
    ]);
  };
  const editLabel = async (l: CardLink) => {
    const v = await askText(t('连线文字'), l.label, t('例如：导致、对比、例子'));
    if (v !== null) updateLink(l.id, { label: v });
  };

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('textarea, input')) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (selLink) (deleteLink(selLink), setSelLink(null));
      else if (selected && boxes.has(selected)) (removeFromBoard(netId, selected), onSelect(null));
    } else if (e.key === 'Escape') (onSelect(null), setSelLink(null));
    else if (e.key === 'Enter' && selected && boxes.has(selected)) (e.preventDefault(), setEditing({ card: selected }));
  };

  // ---- connections, routed at right angles ----
  const routes = useMemo(() => {
    const out: { l: CardLink; pts: Pt[]; st: ReturnType<typeof styleOf>; mid: Pt }[] = [];
    for (const l of links) {
      const A = boxes.get(l.from),
        B = boxes.get(l.to);
      if (!A || !B) continue;
      const st = styleOf(l, A.card, B.card);
      const ay = rowY(A, l.fromRow) ?? A.y + A.h / 2;
      let by: number;
      if (B.card.kind === 'output') {
        const i = B.bullets.findIndex((x) => x.id === l.id);
        by = B.y + HEAD + 10 + Math.max(0, i) * BULLET + BULLET / 2;
      } else by = rowY(B, l.toRow) ?? B.y + Math.min(B.h / 2, HEAD + 20);
      let pts: Pt[];
      const below = B.y >= A.y + A.h + 20 && B.x < A.x + A.w && B.x + B.w > A.x;
      const above = A.y >= B.y + B.h + 20 && B.x < A.x + A.w && B.x + B.w > A.x;
      if ((below || above) && !l.fromRow && !l.toRow) {
        const x1 = A.x + A.w / 2,
          x2 = B.x + B.w / 2;
        const y1 = below ? A.y + A.h : A.y,
          y2 = below ? B.y : B.y + B.h;
        const my = snap((y1 + y2) / 2);
        pts = [{ x: x1, y: y1 }, { x: x1, y: my }, { x: x2, y: my }, { x: x2, y: y2 }];
      } else if (B.x >= A.x + A.w + 30) {
        const x1 = A.x + A.w,
          x2 = B.x;
        const slots = Math.max(1, Math.floor((x2 - x1 - 40) / 10));
        const cx = x1 + 20 + (hash(l.id) % slots) * 10;
        pts = [{ x: x1, y: ay }, { x: cx, y: ay }, { x: cx, y: by }, { x: x2, y: by }];
      } else if (A.x >= B.x + B.w + 30) {
        const x1 = A.x,
          x2 = B.x + B.w;
        const slots = Math.max(1, Math.floor((x1 - x2 - 40) / 10));
        const cx = x2 + 20 + (hash(l.id) % slots) * 10;
        pts = [{ x: x1, y: ay }, { x: cx, y: ay }, { x: cx, y: by }, { x: x2, y: by }];
      } else {
        const cx = Math.max(A.x + A.w, B.x + B.w) + 30 + (hash(l.id) % 4) * 10;
        pts = [{ x: A.x + A.w, y: ay }, { x: cx, y: ay }, { x: cx, y: by }, { x: B.x + B.w, y: by }];
      }
      const mid = { x: pts[1].x, y: (pts[1].y + pts[2].y) / 2 };
      out.push({ l, pts, st, mid });
    }
    return out;
  }, [links, boxes]); // eslint-disable-line react-hooks/exhaustive-deps

  const f = filter.trim().toLowerCase();
  const matches = (c: Card) => !f || (c.title + ' ' + c.note + ' ' + c.rows.map((r) => r.text).join(' ')).toLowerCase().includes(f);
  const near = new Set<string>();
  if (selected) for (const r of routes) if (r.l.from === selected || r.l.to === selected) (near.add(r.l.from), near.add(r.l.to));
  const fedRows = new Set(links.filter((l) => l.toRow && cards.get(l.from)?.kind === 'source').map((l) => l.to + '|' + l.toRow));

  // ---- render ----
  const renderCard = (b: Box) => {
    const c = b.card;
    const p = c.paperId ? paperMap.get(c.paperId) : undefined;
    const sel = selected === c.id;
    const editTitle = editing?.card === c.id && !editing.row;
    return (
      <div
        key={c.id}
        data-card={c.id}
        className={`gb-card gb-${c.kind}` + (sel ? ' sel' : '') + (near.has(c.id) && !sel ? ' near' : '') + (dragPos?.id === c.id ? ' dragging' : '') + (matches(c) ? '' : ' faded')}
        style={{ left: b.x, top: b.y, width: b.w, height: b.h }}
        onPointerDown={(e) => cardDown(e, b)}
        onDoubleClick={(e) => (e.stopPropagation(), setEditing({ card: c.id }))}
        onContextMenu={(e) => cardMenu(e, b)}
      >
        <div className="gb-head" title={c.title}>
          {editTitle ? (
            <InlineEdit value={c.title} placeholder={t('标题')} onDone={(v) => (setEditing(null), v !== null && v.trim() !== c.title && updateCard(c.id, { title: v.trim() }))} />
          ) : (
            <span>{c.title || <i className="gb-ph">{kindLabel(c.kind)}</i>}</span>
          )}
        </div>
        {c.kind === 'source' && c.paperId && (
          <div className="gb-info" title={p?.title}>
            {p ? p.title : t('（文献已删除）')}
          </div>
        )}
        {c.kind === 'output' && (
          <ul className="gb-bullets">
            {b.bullets.map((l) => (
              <li key={l.id} onPointerDown={(e) => e.stopPropagation()} onClick={() => onSelect(l.from)} title={cards.get(l.from)?.title}>
                {cards.get(l.from)?.title || kindLabel(cards.get(l.from)?.kind ?? 'concept')}
              </li>
            ))}
          </ul>
        )}
        {c.rows.map((r) =>
          editing?.card === c.id && editing.row === r.id ? (
            <div key={r.id} className="gb-row editing">
              <InlineEdit
                value={r.text}
                placeholder={t('输入条目，Enter 下一条')}
                onDone={async (v, next) => {
                  setEditing(null);
                  if (v === null) return void (!r.text && deleteRow(c.id, r.id));
                  if (!v.trim()) return void deleteRow(c.id, r.id);
                  if (v !== r.text) await updateRow(c.id, r.id, v.trim());
                  if (next) setEditing({ card: c.id, row: await addRow(c.id, '', undefined, r.id) });
                }}
              />
            </div>
          ) : (
            <div
              key={r.id}
              data-row={r.id}
              className={'gb-row' + (fedRows.has(c.id + '|' + r.id) ? ' fed' : '')}
              title={r.text + (r.page ? `  (p.${r.page})` : '')}
              onDoubleClick={(e) => (e.stopPropagation(), setEditing({ card: c.id, row: r.id }))}
              onContextMenu={(e) => rowMenu(e, c, r.id)}
            >
              <span>{r.text}</span>
              {r.page ? <em>p.{r.page}</em> : null}
              <span className="gb-handle row" title={t('从这一条拖出连线')} onPointerDown={(e) => handleDown(e, c.id, r.id)} />
            </div>
          ),
        )}
        {c.kind !== 'output' && (
          <div
            className="gb-row add"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={async (e) => (e.stopPropagation(), onSelect(c.id), setEditing({ card: c.id, row: await addRow(c.id) }))}
          >
            ＋
          </div>
        )}
        <span className="gb-handle" title={t('拖到另一张卡片或其中一条上连线；拖到空白处新建卡片')} onPointerDown={(e) => handleDown(e, c.id)} />
      </div>
    );
  };

  const markers: Record<string, [string, number]> = { green: ['#4fae6c', 7], red: ['#e0605a', 7], white: ['#d6d6d6', 7], whiteBig: ['#ececec', 11], redBig: ['#e0605a', 11], gray: ['#9a9aa2', 7] };
  const g = GRID * view.k;
  const laneOrder: CardKind[] = ['source', 'concept', 'output'];

  return (
    <div
      ref={wrapRef}
      className={'gb' + (connect ? ' connecting' : '') + (dropHint ? ' drop' : '')}
      tabIndex={0}
      onPointerDown={bgDown}
      onDoubleClick={bgDouble}
      onKeyDown={onKey}
      onDragOver={onDragOver}
      onDragLeave={() => setDropHint(false)}
      onDrop={onDrop}
      style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${g}px ${g}px` }}
    >
      <div className="gb-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
        {/* lane headers: Source → Understanding → Output */}
        <svg className="gb-svg">
          {laneOrder.slice(0, -1).map((k, i) => {
            const x1 = lanes.xs[k] + CARD_W[k],
              x2 = lanes.xs[laneOrder[i + 1]];
            if (x2 - x1 < 30) return null;
            return <line key={k} x1={x1 + 6} y1={lanes.top + 18} x2={x2 - 6} y2={lanes.top + 18} stroke="#e8e8e8" strokeWidth={2.5} markerEnd="url(#gb-whiteBig)" />;
          })}
        </svg>
        {laneOrder.map((k) => (
          <div
            key={k}
            className="gb-lane"
            style={{ left: lanes.xs[k], top: lanes.top, width: CARD_W[k] }}
            title={t('新建一张「{k}」卡片', { k: kindLabel(k) })}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={async () => {
              const ys = [...boxes.values()].filter((b) => b.card.kind === k);
              const spot = await freeSpot(netId, k, { x: lanes.xs[k], y: ys.length ? Math.max(...ys.map((b) => b.y + b.h)) + GRID * 2 : lanes.top + 120 });
              await newCardAt(k, spot.x, spot.y);
            }}
          >
            {kindLabel(k)} <span>{({ source: 'Source', concept: 'Understanding', output: 'Output' } as const)[k]}</span> <b>＋</b>
          </div>
        ))}

        <svg className="gb-svg">
          <defs>
            {Object.entries(markers).map(([k, [c, s]]) => (
              <marker key={k} id={'gb-' + k} viewBox="0 0 10 10" refX="9" refY="5" markerWidth={s} markerHeight={s} markerUnits="userSpaceOnUse" orient="auto">
                <path d="M0,0 L10,5 L0,10 z" fill={c} />
              </marker>
            ))}
          </defs>
          {routes.map(({ l, pts, st }) => {
            const hot = selLink === l.id || (selected && (l.from === selected || l.to === selected));
            const d = 'M' + pts.map((p) => `${p.x},${p.y}`).join(' L');
            return (
              <g key={l.id} opacity={selected && !hot ? 0.35 : 1}>
                <path d={d} fill="none" stroke={st.c} strokeWidth={hot ? st.w + 0.8 : st.w} strokeDasharray={st.dash} markerEnd={`url(#gb-${st.m})`} />
                <path className="gb-hit" d={d} onPointerDown={(e) => (e.stopPropagation(), setSelLink(l.id), onSelect(null))} onDoubleClick={(e) => (e.stopPropagation(), editLabel(l))} onContextMenu={(e) => linkMenu(e, l)}>
                  <title>{l.label || t('双击添加文字，右键更多')}</title>
                </path>
              </g>
            );
          })}
          {connect && <path d={`M${connect.a.x},${connect.a.y} L${connect.b.x},${connect.a.y} L${connect.b.x},${connect.b.y}`} fill="none" stroke="#7aa2ff" strokeWidth={2} strokeDasharray="5 4" />}
        </svg>
        {routes.map(({ l, mid }) =>
          l.label ? (
            <div key={'t' + l.id} className={'gb-tag' + (selLink === l.id ? ' sel' : '')} style={{ left: mid.x, top: mid.y }} onPointerDown={(e) => (e.stopPropagation(), setSelLink(l.id))} onDoubleClick={() => editLabel(l)} onContextMenu={(e) => linkMenu(e, l)}>
              {l.label}
            </div>
          ) : null,
        )}
        {[...boxes.values()].map(renderCard)}
      </div>

      <div className="gb-zoom" onPointerDown={(e) => e.stopPropagation()}>
        <button className="mini" onClick={() => zoomCenter(1 / 1.2)}>－</button>
        <span>{Math.round(view.k * 100)}%</span>
        <button className="mini" onClick={() => zoomCenter(1.2)}>＋</button>
        <button className="mini" onClick={fit} title={t('显示全部')}>⤢</button>
      </div>
      {placed && !boxes.size && <div className="gb-empty">{t('点上方的「来源 / 理解 / 输出」新建卡片，或从左边的数据集把卡片拖进来')}</div>}
    </div>
  );
}

/** in-place editor: Enter saves (and asks for the next row), Esc cancels, clicking away saves */
function InlineEdit({ value, placeholder, onDone }: { value: string; placeholder?: string; onDone: (v: string | null, next?: boolean) => void }) {
  const [v, setV] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const latest = useRef(v);
  latest.current = v;
  const mounted = useRef(false);
  const finish = (r: string | null, next?: boolean) => {
    if (done.current) return;
    done.current = true;
    onDone(r, next);
  };
  useEffect(() => {
    mounted.current = true;
    ref.current?.focus({ preventScroll: true });
    return () => {
      mounted.current = false;
      queueMicrotask(() => !mounted.current && finish(latest.current));
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <input
      ref={ref}
      className="gb-edit"
      value={v}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => finish(v)}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') finish(null);
        else if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.preventDefault(), finish(v, true));
      }}
    />
  );
}
