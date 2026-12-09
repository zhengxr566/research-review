import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { db, type BoardCard, type Paper, type QuestionLink, type ResearchQuestion } from '../db';
import { authorShort } from '../lib/citation';
import { addEdge, addNote, CARD_COLORS, deleteEdge, pinPaper, removeCard, savePositions, updateCard, updateEdge } from '../lib/board';
import { deleteQuestion, linkPaper, questionTree, ROLE_COLOR, roleLabel, ROLES, unlink, updateLink, updateQuestion } from '../lib/questions';
import { askText, confirmDialog, useMenu, useStore, type MenuItem } from '../store';
import Icon from './Icon';
import { t } from '../i18n';

const W = { q: 260, p: 230, n: 240 } as const;
const EST_H = { q: 112, p: 104, n: 92 } as const;
const COL = 580; // horizontal step of the tree layout
type Kind = keyof typeof W;
interface Item {
  ref: string;
  kind: Kind;
  q?: ResearchQuestion;
  p?: Paper;
  card?: BoardCard;
}
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const kindOf = (ref: string) => ref[0] as Kind;
const paperLabel = (p: Paper) => `${authorShort(p)} ${p.year ?? ''}`.trim();

/** questions left → right by depth, each question's papers in a column beside it */
function treeLayout(questions: ResearchQuestion[], links: QuestionLink[], hasPaper: (id: string) => boolean, x0: number, y0: number) {
  const out = new Map<string, { x: number; y: number }>();
  const place = (q: ResearchQuestion, depth: number, y: number): number => {
    const x = x0 + depth * COL;
    out.set('q:' + q.id, { x, y });
    let py = y;
    for (const l of links.filter((l) => l.questionId === q.id)) {
      const r = 'p:' + l.paperId;
      if (out.has(r) || !hasPaper(l.paperId)) continue;
      out.set(r, { x: x + 300, y: py });
      py += 140;
    }
    let cy = y;
    for (const c of questions.filter((c) => c.parentId === q.id).sort((a, b) => a.order - b.order)) cy = place(c, depth + 1, cy);
    return Math.max(y + 170, py + 30, cy);
  };
  let y = y0;
  for (const q of questions.filter((q) => !q.parentId || !questions.some((p) => p.id === q.parentId)).sort((a, b) => a.order - b.order)) y = place(q, 0, y);
  return out;
}

/** point where a curve leaves the card, and the control direction */
function route(a: Rect, b: Rect) {
  const acx = a.x + a.w / 2,
    acy = a.y + a.h / 2,
    bcx = b.x + b.w / 2,
    bcy = b.y + b.h / 2;
  const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
  const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
  if (gapX <= 0 && gapY <= 0) return { p0: { x: acx, y: acy }, p1: { x: acx, y: acy }, p2: { x: bcx, y: bcy }, p3: { x: bcx, y: bcy } };
  if (gapX >= gapY) {
    const right = bcx > acx;
    const p0 = { x: right ? a.x + a.w : a.x, y: acy },
      p3 = { x: right ? b.x : b.x + b.w, y: bcy };
    const d = Math.max(40, Math.abs(p3.x - p0.x) / 2) * (right ? 1 : -1);
    return { p0, p1: { x: p0.x + d, y: p0.y }, p2: { x: p3.x - d, y: p3.y }, p3 };
  }
  const down = bcy > acy;
  const p0 = { x: acx, y: down ? a.y + a.h : a.y },
    p3 = { x: bcx, y: down ? b.y : b.y + b.h };
  const d = Math.max(40, Math.abs(p3.y - p0.y) / 2) * (down ? 1 : -1);
  return { p0, p1: { x: p0.x, y: p0.y + d }, p2: { x: p3.x, y: p3.y - d }, p3 };
}

/**
 * Heptabase-style whiteboard: questions, papers and free note cards placed by hand,
 * connected by the question tree, the paper links and lines drawn between cards.
 */
export default function CardBoard({
  netId,
  questions,
  links,
  paperMap,
  selected,
  onSelect,
  onOpen,
  onAddChild,
  focusNonce,
  filter,
}: {
  netId: string;
  questions: ResearchQuestion[];
  links: QuestionLink[];
  paperMap: Map<string, Paper>;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onOpen: (id: string) => void;
  onAddChild: (questionId: string) => void;
  focusNonce: number;
  filter: string;
}) {
  const showMenu = useMenu((s) => s.show);
  const setStatus = useStore((s) => s.setStatus);
  const cards = useLiveQuery(() => db.boardCards.where('netId').equals(netId).toArray(), [netId]);
  const bEdges = useLiveQuery(() => db.boardEdges.where('netId').equals(netId).toArray(), [netId]) ?? [];
  const wrapRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ x: 40, y: 40, k: 1 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const [, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const dragPos = useRef(new Map<string, { x: number; y: number }>());
  const sizes = useRef(new Map<string, { w: number; h: number }>());
  const [editing, setEditing] = useState<string | null>(null);
  const [selEdge, setSelEdge] = useState<string | null>(null);
  const [connect, setConnect] = useState<{ from: string; x: number; y: number } | null>(null);
  const [paperSearch, setPaperSearch] = useState<string | null>(null);

  // ---- what is on the board ----
  const cardMap = useMemo(() => new Map((cards ?? []).map((c) => [c.ref, c])), [cards]);
  const items = useMemo(() => {
    const out: Item[] = [];
    for (const { q } of questionTree(questions.map((q) => (questions.some((p) => p.id === q.parentId) ? q : { ...q, parentId: null }))))
      out.push({ ref: 'q:' + q.id, kind: 'q', q: questions.find((x) => x.id === q.id), card: cardMap.get('q:' + q.id) });
    const pids = new Set(links.map((l) => l.paperId));
    for (const c of cards ?? []) if (c.ref.startsWith('p:') && c.pinned) pids.add(c.ref.slice(2));
    for (const pid of pids) {
      const p = paperMap.get(pid);
      if (p) out.push({ ref: 'p:' + pid, kind: 'p', p, card: cardMap.get('p:' + pid) });
    }
    for (const c of cards ?? []) if (c.ref.startsWith('n:')) out.push({ ref: c.ref, kind: 'n', card: c });
    return out;
  }, [questions, links, paperMap, cards, cardMap]);
  const itemMap = useMemo(() => new Map(items.map((i) => [i.ref, i])), [items]);

  const rectOf = (ref: string): Rect | null => {
    const it = itemMap.get(ref);
    if (!it) return null;
    const p = dragPos.current.get(ref) ?? it.card;
    if (!p) return null;
    const s = sizes.current.get(ref);
    return { x: p.x, y: p.y, w: s?.w ?? W[it.kind], h: s?.h ?? EST_H[it.kind] };
  };

  const visibleCenter = () => {
    const el = wrapRef.current;
    const v = viewRef.current;
    const w = el?.clientWidth ?? 800,
      h = el?.clientHeight ?? 600;
    return { x: (w / 2 - v.x) / v.k, y: (h / 2 - v.y) / v.k };
  };

  // ---- give new questions / papers a place (once; afterwards they stay where they are put) ----
  const placing = useRef(new Set<string>());
  useEffect(() => {
    if (!cards) return;
    const missing = items.filter((i) => i.kind !== 'n' && !i.card && !placing.current.has(i.ref));
    if (!missing.length) return;
    const placed = items.filter((i) => i.card);
    let out: { ref: string; x: number; y: number }[];
    if (!placed.some((i) => i.kind !== 'n')) {
      const lay = treeLayout(questions, links, (id) => paperMap.has(id), 0, 0);
      let y = Math.max(0, ...[...lay.values()].map((p) => p.y)) + 180;
      out = missing.map((i) => ({ ref: i.ref, ...(lay.get(i.ref) ?? { x: 0, y: (y += 130) - 130 }) }));
    } else {
      const rects: Rect[] = placed.map((i) => rectOf(i.ref)!).filter(Boolean);
      const pos = new Map(placed.map((i) => [i.ref, i.card!]));
      out = [];
      for (const it of missing) {
        const w = W[it.kind],
          h = EST_H[it.kind];
        let target = visibleCenter();
        target = { x: target.x - w / 2, y: target.y - h / 2 };
        if (it.kind === 'q' && it.q?.parentId && pos.get('q:' + it.q.parentId)) {
          const par = pos.get('q:' + it.q.parentId)!;
          target = { x: par.x + COL, y: par.y };
        } else if (it.kind === 'p') {
          const l = links.find((l) => l.paperId === it.ref.slice(2) && pos.get('q:' + l.questionId));
          if (l) {
            const q = pos.get('q:' + l.questionId)!;
            target = { x: q.x + 300, y: q.y };
          }
        }
        const free = (x: number, y: number) => rects.every((r) => x + w + 20 < r.x || x > r.x + r.w + 20 || y + h + 20 < r.y || y > r.y + r.h + 20);
        let { x, y } = target;
        for (let i = 0; i < 80 && !free(x, y); i++) y += 40;
        rects.push({ x, y, w, h });
        pos.set(it.ref, { x, y } as BoardCard);
        out.push({ ref: it.ref, x, y });
      }
    }
    out.forEach((o) => placing.current.add(o.ref));
    savePositions(netId, out).finally(() => out.forEach((o) => placing.current.delete(o.ref)));
  }, [items, cards]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- view: fit, centre on selection ----
  const fit = () => {
    const el = wrapRef.current;
    const rs = items.map((i) => rectOf(i.ref)).filter(Boolean) as Rect[];
    if (!el || !rs.length) return;
    const minX = Math.min(...rs.map((r) => r.x)) - 60,
      minY = Math.min(...rs.map((r) => r.y)) - 60,
      maxX = Math.max(...rs.map((r) => r.x + r.w)) + 60,
      maxY = Math.max(...rs.map((r) => r.y + r.h)) + 60;
    const k = Math.min(1.1, Math.max(0.2, Math.min(el.clientWidth / (maxX - minX), el.clientHeight / (maxY - minY))));
    setView({ k, x: (el.clientWidth - (maxX - minX) * k) / 2 - minX * k, y: (el.clientHeight - (maxY - minY) * k) / 2 - minY * k });
  };
  const fitted = useRef<string | null>(null);
  useEffect(() => {
    if (!cards || fitted.current === netId || !items.some((i) => i.card)) return;
    fitted.current = netId;
    requestAnimationFrame(fit);
  }, [cards, netId, items]); // eslint-disable-line react-hooks/exhaustive-deps

  const reveal = (ref: string, force = false) => {
    const r = rectOf(ref);
    const el = wrapRef.current;
    if (!r || !el) return;
    const v = viewRef.current;
    const sx = r.x * v.k + v.x,
      sy = r.y * v.k + v.y;
    const inside = sx > 20 && sy > 20 && sx + r.w * v.k < el.clientWidth - 20 && sy + r.h * v.k < el.clientHeight - 20;
    if (inside && !force) return;
    const k = Math.max(v.k, 0.6);
    setView({ k, x: el.clientWidth / 2 - (r.x + r.w / 2) * k, y: el.clientHeight / 2 - (r.y + r.h / 2) * k });
  };
  useEffect(() => {
    if (selected) requestAnimationFrame(() => reveal(selected));
  }, [selected, focusNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- card sizes (for drawing lines to the card edges) ----
  const ro = useMemo(
    () =>
      new ResizeObserver((es) => {
        let changed = false;
        for (const e of es) {
          const el = e.target as HTMLElement;
          const ref = el.dataset.ref!;
          const o = sizes.current.get(ref);
          if (!o || o.w !== el.offsetWidth || o.h !== el.offsetHeight) (sizes.current.set(ref, { w: el.offsetWidth, h: el.offsetHeight }), (changed = true));
        }
        if (changed) bump();
      }),
    [],
  );
  useEffect(() => () => ro.disconnect(), [ro]);
  const observe = (el: HTMLDivElement | null) => {
    if (el && !el.dataset.obs) {
      el.dataset.obs = '1';
      ro.observe(el);
    }
  };

  // ---- pan / zoom ----
  const toWorld = (cx: number, cy: number) => {
    const r = wrapRef.current!.getBoundingClientRect();
    const v = viewRef.current;
    return { x: (cx - r.left - v.x) / v.k, y: (cy - r.top - v.y) / v.k };
  };
  const zoomAt = (k: number, mx: number, my: number) => {
    const v = viewRef.current;
    k = Math.min(2.5, Math.max(0.15, k));
    setView({ k, x: mx - ((mx - v.x) / v.k) * k, y: my - ((my - v.y) / v.k) * k });
  };
  useLayoutEffect(() => {
    const el = wrapRef.current!;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('.cb-search')) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoomAt(viewRef.current.k * Math.exp(-e.deltaY * 0.004), e.clientX - r.left, e.clientY - r.top);
      else setView((v) => ({ ...v, x: v.x - (e.shiftKey ? e.deltaY : e.deltaX), y: v.y - (e.shiftKey ? 0 : e.deltaY) }));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const track = (e: React.PointerEvent, move: (ev: PointerEvent, moved: boolean) => void, up: (ev: PointerEvent, moved: boolean) => void) => {
    const sx = e.clientX,
      sy = e.clientY;
    let moved = false;
    const mv = (ev: PointerEvent) => {
      if (!moved && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 3) moved = true;
      if (moved) move(ev, moved);
    };
    const u = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', u);
      up(ev, moved);
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', u);
  };

  const bgDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.cb-card, .cb-label, .cb-tools, .cb-zoom, .cb-hit, .cb-search')) return;
    wrapRef.current?.focus({ preventScroll: true });
    const v0 = viewRef.current;
    track(
      e,
      (ev) => setView((v) => ({ ...v, x: v0.x + ev.clientX - e.clientX, y: v0.y + ev.clientY - e.clientY })),
      (_ev, moved) => {
        if (!moved) (onSelect(null), setSelEdge(null), setEditing(null));
      },
    );
  };

  const newNoteAt = async (x: number, y: number, from?: string) => {
    const ref = await addNote(netId, x, y);
    if (from) await addEdge(netId, from, ref);
    onSelect(ref);
    setEditing(ref);
    return ref;
  };
  const bgDouble = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('.cb-card, .cb-label, .cb-tools, .cb-zoom, .cb-hit, .cb-search')) return;
    const w = toWorld(e.clientX, e.clientY);
    newNoteAt(w.x - W.n / 2, w.y - 24);
  };

  // ---- cards: drag, connect ----
  const cardDown = (e: React.PointerEvent, ref: string) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('textarea, input, button, select, .cb-handle')) return;
    e.stopPropagation();
    wrapRef.current?.focus({ preventScroll: true });
    if (selected !== ref) onSelect(ref);
    setSelEdge(null);
    const r = rectOf(ref);
    if (!r) return;
    const k = viewRef.current.k;
    track(
      e,
      (ev) => {
        dragPos.current.set(ref, { x: r.x + (ev.clientX - e.clientX) / k, y: r.y + (ev.clientY - e.clientY) / k });
        bump();
      },
      async (_ev, moved) => {
        const p = dragPos.current.get(ref);
        if (moved && p) await savePositions(netId, [{ ref, ...p }]);
        dragPos.current.delete(ref);
        bump();
      },
    );
  };

  const join = async (a: string, b: string) => {
    const kq = [a, b].find((r) => r.startsWith('q:')),
      kp = [a, b].find((r) => r.startsWith('p:'));
    if (kq && kp) {
      if (!links.some((l) => l.questionId === kq.slice(2) && l.paperId === kp.slice(2))) {
        await linkPaper(kq.slice(2), kp.slice(2), 'related');
        setStatus(t('已把论文挂到这个问题（相关），可在右栏改成支持、反驳等'));
        setTimeout(() => setStatus(''), 3000);
      }
      return;
    }
    await addEdge(netId, a, b);
  };

  const handleDown = (e: React.PointerEvent, from: string) => {
    e.stopPropagation();
    e.preventDefault();
    const w0 = toWorld(e.clientX, e.clientY);
    setConnect({ from, ...w0 });
    track(
      e,
      (ev) => setConnect({ from, ...toWorld(ev.clientX, ev.clientY) }),
      async (ev, moved) => {
        setConnect(null);
        if (!moved) return;
        const hit = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest<HTMLElement>('[data-ref]');
        const to = hit?.dataset.ref;
        if (to && to !== from && itemMap.has(to)) await join(from, to);
        else if (!to) {
          const w = toWorld(ev.clientX, ev.clientY);
          await newNoteAt(w.x, w.y - 24, from);
        }
      },
    );
  };

  // ---- menus ----
  const colorMenu = (ref: string): MenuItem => ({
    label: t('卡片颜色'),
    submenu: [
      { label: t('默认'), onClick: () => updateCard(netId, ref, { color: undefined }) },
      ...Object.keys(CARD_COLORS).map((c) => ({ label: t(({ red: '红', orange: '橙', yellow: '黄', green: '绿', blue: '蓝', purple: '紫', gray: '灰' } as Record<string, string>)[c]), onClick: () => updateCard(netId, ref, { color: c }) })),
    ],
  });
  const cardMenu = (e: React.MouseEvent, it: Item) => {
    e.preventDefault();
    e.stopPropagation();
    onSelect(it.ref);
    const r = rectOf(it.ref);
    const noteNext = { label: t('新建相连的笔记卡片'), onClick: () => r && newNoteAt(r.x + r.w + 80, r.y, it.ref) };
    if (it.kind === 'q' && it.q) {
      const q = it.q;
      showMenu(e, [
        { label: t('编辑问题'), onClick: () => setEditing(it.ref) },
        { label: t('添加子问题'), onClick: () => onAddChild(q.id) },
        noteNext,
        colorMenu(it.ref),
        { divider: true, label: '' },
        { label: t('删除研究问题'), danger: true, onClick: async () => { if (await confirmDialog(t('删除研究问题'), t('删除「{name}」？子问题会移到上一级，论文本身不会被删除。', { name: q.text.slice(0, 40) }))) (await deleteQuestion(q.id), onSelect(null)); } },
      ]);
    } else if (it.kind === 'p' && it.p) {
      const p = it.p;
      const linked = links.some((l) => l.paperId === p.id);
      showMenu(e, [
        { label: t('阅读 PDF'), disabled: !p.hasFile, onClick: () => onOpen(it.ref) },
        noteNext,
        colorMenu(it.ref),
        { divider: true, label: '' },
        { label: linked ? t('从白板移除（先从问题中移除）') : t('从白板移除'), disabled: linked, onClick: () => removeCard(netId, it.ref) },
      ]);
    } else {
      showMenu(e, [
        { label: t('编辑'), onClick: () => setEditing(it.ref) },
        noteNext,
        colorMenu(it.ref),
        { divider: true, label: '' },
        { label: t('删除卡片'), danger: true, onClick: () => removeNote(it.ref) },
      ]);
    }
  };
  const removeNote = async (ref: string) => {
    const c = cardMap.get(ref);
    if (c?.text?.trim() && !(await confirmDialog(t('删除卡片'), t('删除这张笔记卡片？')))) return;
    await removeCard(netId, ref);
    if (selected === ref) onSelect(null);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('textarea, input')) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (selEdge) (deleteEdge(selEdge), setSelEdge(null));
      else if (selected?.startsWith('n:')) removeNote(selected);
    } else if (e.key === 'Escape') (onSelect(null), setSelEdge(null));
    else if (e.key === 'Enter' && selected && (selected.startsWith('n:') || selected.startsWith('q:'))) (e.preventDefault(), setEditing(selected));
  };

  // ---- edges ----
  const qIds = new Set(questions.map((q) => q.id));
  const edges: { key: string; a: string; b: string; color: string; width: number; dash?: string; arrow?: boolean; label?: string; custom?: string; link?: QuestionLink }[] = [];
  for (const q of questions) if (q.parentId && qIds.has(q.parentId)) edges.push({ key: 's' + q.id, a: 'q:' + q.parentId, b: 'q:' + q.id, color: '#1f5f4a', width: 2.4 });
  for (const l of links)
    if (paperMap.has(l.paperId))
      edges.push({ key: 'l' + l.id, a: 'q:' + l.questionId, b: 'p:' + l.paperId, color: ROLE_COLOR[l.role], width: 1.8, dash: l.role === 'background' || l.role === 'related' ? '6 5' : undefined, link: l });
  for (const e of bEdges) if (itemMap.has(e.from) && itemMap.has(e.to)) edges.push({ key: 'e' + e.id, a: e.from, b: e.to, color: '#8a8a94', width: 1.6, arrow: true, label: e.label, custom: e.id });

  const edgeMenu = (ev: React.MouseEvent, e: (typeof edges)[number]) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (e.custom) {
      const id = e.custom;
      setSelEdge(id);
      showMenu(ev, [
        { label: t('编辑连线文字…'), onClick: async () => { const v = await askText(t('连线文字'), e.label ?? '', t('例如：导致、对比、例子')); if (v !== null) updateEdge(id, { label: v ?? '' }); } },
        { divider: true, label: '' },
        { label: t('删除连线'), danger: true, onClick: () => deleteEdge(id) },
      ]);
    } else if (e.link) {
      const l = e.link;
      showMenu(ev, [
        ...ROLES.map((r) => ({ label: (l.role === r ? '✓ ' : '　') + roleLabel(r), onClick: () => updateLink(l.id, { role: r }) })),
        { divider: true, label: '' },
        { label: t('从这个问题移除'), danger: true, onClick: () => unlink(l.id) },
      ]);
    }
  };

  const f = filter.trim().toLowerCase();
  const matches = (it: Item) =>
    !f ||
    (it.q && (it.q.text + ' ' + it.q.note).toLowerCase().includes(f)) ||
    (it.p && (it.p.title + ' ' + it.p.authors.join(' ') + ' ' + (it.p.year ?? '')).toLowerCase().includes(f)) ||
    (it.card?.text ?? '').toLowerCase().includes(f);

  const near = new Set<string>();
  if (selected) for (const e of edges) if (e.a === selected || e.b === selected) (near.add(e.a), near.add(e.b));

  // ---- render ----
  const cardBody = (it: Item) => {
    const isEditing = editing === it.ref;
    if (it.kind === 'q' && it.q) {
      const q = it.q;
      const ls = links.filter((l) => l.questionId === q.id && paperMap.has(l.paperId));
      const kids = questions.filter((c) => c.parentId === q.id).length;
      return (
        <>
          <div className="cb-kind"><Icon name="network" size={11} /> {t('研究问题')}</div>
          {isEditing ? (
            <InlineEdit value={q.text} singleLine onDone={(v) => (setEditing(null), v !== null && v.trim() && v.trim() !== q.text && updateQuestion(q.id, { text: v.trim() }))} />
          ) : (
            <div className="cb-qtext">{q.text || <span className="muted">{t('（未命名问题）')}</span>}</div>
          )}
          {q.note && <div className="cb-note">{q.note}</div>}
          {(ls.length > 0 || kids > 0) && (
            <div className="cb-foot">
              {ROLES.map((r) => {
                const n = ls.filter((l) => l.role === r).length;
                return n ? <span key={r} title={roleLabel(r)}><i style={{ background: ROLE_COLOR[r] }} />{n}</span> : null;
              })}
              {kids > 0 && <span title={t('子问题')}>↳ {kids}</span>}
            </div>
          )}
        </>
      );
    }
    if (it.kind === 'p' && it.p) {
      const p = it.p;
      const ls = links.filter((l) => l.paperId === p.id);
      const finding = ls.find((l) => l.finding)?.finding;
      return (
        <>
          <div className="cb-kind"><Icon name={p.hasFile ? 'fileText' : 'file'} size={11} /> {paperLabel(p)}</div>
          <div className="cb-ptitle">{p.title}</div>
          {finding && <div className="cb-note">{finding}</div>}
          {ls.length > 0 && (
            <div className="cb-foot">
              {[...new Set(ls.map((l) => l.role))].map((r) => <span key={r}><i style={{ background: ROLE_COLOR[r] }} />{roleLabel(r)}</span>)}
            </div>
          )}
        </>
      );
    }
    const text = it.card?.text ?? '';
    const [title, ...rest] = text.split('\n');
    return isEditing ? (
      <InlineEdit value={text} onDone={(v) => (setEditing(null), v !== null && v !== text && updateCard(netId, it.ref, { text: v }))} />
    ) : text.trim() ? (
      <>
        <div className="cb-ntitle">{title}</div>
        {rest.join('\n').trim() && <div className="cb-nbody">{rest.join('\n').trim()}</div>}
      </>
    ) : (
      <div className="muted small">{t('双击输入笔记…')}</div>
    );
  };

  const pr = connect && rectOf(connect.from);
  const searchHits =
    paperSearch !== null && paperSearch.trim()
      ? [...paperMap.values()].filter((p) => !itemMap.has('p:' + p.id) && (p.title + ' ' + p.authors.join(' ') + ' ' + (p.year ?? '')).toLowerCase().includes(paperSearch.trim().toLowerCase())).slice(0, 8)
      : [];

  return (
    <div
      ref={wrapRef}
      className={'cb' + (connect ? ' connecting' : '')}
      tabIndex={0}
      onPointerDown={bgDown}
      onDoubleClick={bgDouble}
      onKeyDown={onKey}
      style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${22 * view.k}px ${22 * view.k}px` }}
    >
      <div className="cb-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
        <svg className="cb-edges">
          <defs>
            <marker id="cb-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" fill="#8a8a94" />
            </marker>
          </defs>
          {edges.map((e) => {
            const a = rectOf(e.a),
              b = rectOf(e.b);
            if (!a || !b) return null;
            const { p0, p1, p2, p3 } = route(a, b);
            const d = `M${p0.x},${p0.y} C${p1.x},${p1.y} ${p2.x},${p2.y} ${p3.x},${p3.y}`;
            const hot = (selected && (e.a === selected || e.b === selected)) || (e.custom && e.custom === selEdge);
            return (
              <g key={e.key}>
                <path d={d} fill="none" stroke={e.color} strokeWidth={hot ? e.width + 1.2 : e.width} strokeDasharray={e.dash} opacity={selected && !hot ? 0.45 : 0.9} markerEnd={e.arrow ? 'url(#cb-arrow)' : undefined} />
                {(e.custom || e.link) && (
                  <path
                    className="cb-hit"
                    d={d}
                    onPointerDown={(ev) => (ev.stopPropagation(), e.custom ? (setSelEdge(e.custom), onSelect(null)) : (setSelEdge(null), onSelect(e.b)))}
                    onDoubleClick={(ev) => (ev.stopPropagation(), e.custom && askText(t('连线文字'), e.label ?? '', t('例如：导致、对比、例子')).then((v) => void (v !== null && updateEdge(e.custom!, { label: v }))))}
                    onContextMenu={(ev) => edgeMenu(ev, e)}
                  >
                    <title>{e.link ? roleLabel(e.link.role) + (e.link.finding ? '：' + e.link.finding : '') : e.label || t('双击添加文字，右键删除')}</title>
                  </path>
                )}
              </g>
            );
          })}
          {connect && pr && <line x1={pr.x + pr.w} y1={pr.y + pr.h / 2} x2={connect.x} y2={connect.y} stroke="var(--accent)" strokeWidth={2} strokeDasharray="5 4" />}
        </svg>
        {edges.map((e) => {
          if (!e.custom || !e.label) return null;
          const a = rectOf(e.a),
            b = rectOf(e.b);
          if (!a || !b) return null;
          const { p0, p1, p2, p3 } = route(a, b);
          return (
            <div
              key={'L' + e.key}
              className={'cb-label' + (selEdge === e.custom ? ' sel' : '')}
              style={{ left: (p0.x + 3 * p1.x + 3 * p2.x + p3.x) / 8, top: (p0.y + 3 * p1.y + 3 * p2.y + p3.y) / 8 }}
              onPointerDown={(ev) => (ev.stopPropagation(), setSelEdge(e.custom!), onSelect(null))}
              onDoubleClick={(ev) => (ev.stopPropagation(), askText(t('连线文字'), e.label ?? '').then((v) => void (v !== null && updateEdge(e.custom!, { label: v }))))}
              onContextMenu={(ev) => edgeMenu(ev, e)}
            >
              {e.label}
            </div>
          );
        })}
        {items.map((it) => {
          const r = rectOf(it.ref);
          if (!r) return null;
          const col = it.card?.color ? CARD_COLORS[it.card.color] : undefined;
          const sel = selected === it.ref;
          return (
            <div
              key={it.ref}
              ref={observe}
              data-ref={it.ref}
              className={`cb-card cb-${it.kind}` + (sel ? ' sel' : '') + (near.has(it.ref) && !sel ? ' near' : '') + (dragPos.current.has(it.ref) ? ' dragging' : '') + (matches(it) ? '' : ' faded')}
              style={{ left: r.x, top: r.y, width: W[it.kind], ...(col ? { background: col[0], borderColor: col[1] } : {}) }}
              onPointerDown={(e) => cardDown(e, it.ref)}
              onDoubleClick={(e) => (e.stopPropagation(), it.kind === 'p' ? onOpen(it.ref) : setEditing(it.ref))}
              onContextMenu={(e) => cardMenu(e, it)}
            >
              {cardBody(it)}
              <span className="cb-handle" title={t('拖到另一张卡片上连线；拖到空白处新建卡片')} onPointerDown={(e) => handleDown(e, it.ref)} />
            </div>
          );
        })}
      </div>

      <div className="cb-tools" onPointerDown={(e) => e.stopPropagation()}>
        <button onClick={() => { const c = visibleCenter(); newNoteAt(c.x - W.n / 2, c.y - 40); }} title={t('新建笔记卡片（也可双击空白处）')}><Icon name="note" size={14} /> {t('卡片')}</button>
        <button onClick={() => setPaperSearch(paperSearch === null ? '' : null)} title={t('把文献库里的论文放到白板上')}><Icon name="fileText" size={14} /> {t('论文')}</button>
        <button
          title={t('按问题树重新排列问题和论文卡片（笔记卡片不动）')}
          onClick={async () => {
            if (!(await confirmDialog(t('整理布局'), t('按问题树重新排列问题和论文卡片？手动调整的位置会被覆盖，笔记卡片不动。')))) return;
            const lay = treeLayout(questions, links, (id) => paperMap.has(id), 0, 0);
            await savePositions(netId, [...lay].map(([ref, p]) => ({ ref, ...p })));
            requestAnimationFrame(fit);
          }}
        >
          <Icon name="grip" size={14} /> {t('整理')}
        </button>
        {paperSearch !== null && (
          <div className="cb-search">
            <div className="search-box"><Icon name="search" size={14} /><input className="search" autoFocus value={paperSearch} placeholder={t('搜索标题、作者…')} onChange={(e) => setPaperSearch(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setPaperSearch(null)} /></div>
            {searchHits.map((p, i) => (
              <div
                key={p.id}
                className="qv-match"
                onClick={async () => {
                  const c = visibleCenter();
                  await pinPaper(netId, p.id, c.x - W.p / 2 + i * 0, c.y - 50);
                  setPaperSearch(null);
                  onSelect('p:' + p.id);
                }}
              >
                <Icon name="plus" size={12} /> <b>{paperLabel(p)}</b> {p.title}
              </div>
            ))}
            {paperSearch.trim() && !searchHits.length && <div className="muted small" style={{ padding: 6 }}>{t('没有找到')}</div>}
          </div>
        )}
      </div>
      <div className="cb-zoom" onPointerDown={(e) => e.stopPropagation()}>
        <button className="mini" onClick={() => zoomAt(view.k / 1.2, (wrapRef.current?.clientWidth ?? 0) / 2, (wrapRef.current?.clientHeight ?? 0) / 2)}>－</button>
        <span>{Math.round(view.k * 100)}%</span>
        <button className="mini" onClick={() => zoomAt(view.k * 1.2, (wrapRef.current?.clientWidth ?? 0) / 2, (wrapRef.current?.clientHeight ?? 0) / 2)}>＋</button>
        <button className="mini" onClick={fit} title={t('显示全部')}>⤢</button>
      </div>
      {!items.length && <div className="cb-empty">{t('双击空白处新建卡片')}</div>}
    </div>
  );
}

/** textarea that edits a card in place: Enter (question) / Ctrl+Enter (note) or clicking away saves, Esc cancels */
function InlineEdit({ value, onDone, singleLine }: { value: string; onDone: (v: string | null) => void; singleLine?: boolean }) {
  const [v, setV] = useState(value);
  const ref = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  const finish = (r: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(r);
  };
  const latest = useRef(v);
  const mounted = useRef(false);
  latest.current = v;
  useEffect(() => {
    const el = ref.current!;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
    mounted.current = true;
    // closed without a blur: keep what was typed (deferred, so StrictMode's test remount does not count)
    return () => {
      mounted.current = false;
      queueMicrotask(() => !mounted.current && finish(latest.current));
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const el = ref.current!;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }, [v]);
  return (
    <textarea
      ref={ref}
      className="cb-edit"
      value={v}
      placeholder={singleLine ? t('输入研究问题') : t('第一行是标题…')}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => finish(v)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') finish(null);
        else if (e.key === 'Enter' && (singleLine ? !e.shiftKey : e.ctrlKey || e.metaKey)) (e.preventDefault(), finish(v));
      }}
    />
  );
}
