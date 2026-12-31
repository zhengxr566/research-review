import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { loadView, saveView } from '../lib/boardView';
import Icon from './Icon';
import { drawBoardImage, safeScale } from '../lib/boardImage';
import { db, type Card, type CardKind, type CardLink, type Paper, type Side } from '../db';
import { addFrame, addRow, safeUrl, cardColor, TOPIC_COLORS, cardW, createCard, deleteCard, defaultKind, freeSpot, deleteLink, deleteRow, GRID, isList, kindLabel, linkCards, placeCard, removeFromBoard, showsRows, snap, takeIn, takeOut, updateCard, updateLink, updateRow } from '../lib/cards';
import { typeOf, useCardTypes } from '../lib/cardTypes';
import { firstImage, imageHeight, setCardImage } from '../lib/cardImages';
import { savePositions } from '../lib/board';
import { askText, confirmDialog, useMenu, useStore, type MenuItem } from '../store';
import { primeKeyboard as holdKeyboard } from '../lib/keyboard';
import { breakLines, CITE_H, citeLabel, forgetLines, citesByPlace, layoutRow, layoutTags, textWidth, type TagLayout } from '../lib/cites';
import { parseRich, plainText } from '../lib/rich';
import { CitePop, CiteTags } from './Cites';
import { RichEdit, RichText } from './Rich';
import { t } from '../i18n';

export const DT_CARD = 'application/x-rr-card';

const HEAD = 40;
const HEAD_NONE = 8; // a card shown without its title: just the top padding
const ROW = 24;
const INFO = 36; // paper line on source cards
const BULLET = 22;
const LINE = 16; // each further line of an entry or a listed card
const NOTE_LINE = 18; // topic cards show their note under the list
const NOTE_MAX = 8;
const URL_H = 22; // the web address line at the bottom of a card
/** a web address shortened for the card: host and path, without https:// and www. */
const shortUrl = (u: string) => u.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
/** colours an annotation frame can take (none = the default warm grey) */
export const FRAME_COLORS: Record<string, string> = { yellow: '#c9971c', blue: '#2c5d8a', green: '#2e7566', red: '#a9473f', purple: '#574a8f', gray: '#7a756c' };
const FRAME_NAMES: Record<string, string> = { yellow: '黄', blue: '蓝', green: '绿', red: '红', purple: '紫', gray: '灰' };
const TEXT_MAX = 40; // a card in text form shows up to this many lines of its note
/** the height a listed card is met at by its line: its first line */
const bulletY = (b: Box, i: number) => Math.min(b.y + (b.listTop ?? b.head) + 10 + b.bulletLines.slice(0, Math.max(0, i)).reduce((s, x) => s + BULLET + (x.length - 1) * LINE, 0) + BULLET / 2, b.y + b.h - 10);
/** text already broken into lines */
const Lines = ({ lines }: { lines: string[] }) => (lines.length === 1 ? <>{lines[0]}</> : <>{lines.map((x, i) => <i key={i} className="gb-ln">{x}</i>)}</>);
/** a card shown as a free-text note instead of entries (topics always list) */
const isText = (c: Card) => !!c.asText && !c.asImage && c.kind !== 'topic';
/** a card shown as its picture (entries and note are kept, not shown) */
const isImg = (c: Card) => !!c.asImage && c.kind !== 'topic';

/** a card's picture, loaded from its own table; double-click shows it large */
function BoardImage({ card, height, onOpen }: { card: Card; height: number; onOpen: (src: string) => void }) {
  const img = useLiveQuery(() => (card.image ? db.cardImages.get(card.image.id) : undefined), [card.image?.id]);
  return (
    <div className={'gb-img' + (card.image ? '' : ' empty')} style={{ height }} onDoubleClick={(e) => img && (e.stopPropagation(), onOpen(img.data))}>
      {img ? <img src={img.data} alt="" draggable={false} /> : <i className="gb-ph">{card.image ? '' : t('拖入或粘贴图片')}</i>}
    </div>
  );
}
/** a topic shown as its title alone, centred */
const isTitleOnly = (c: Card) => !!c.titleOnly && c.kind === 'topic';
/** the side of box b nearest to point w */
const nearestSide = (b: { x: number; y: number; w: number; h: number }, w: Pt): Side => {
  const d: [Side, number][] = [['t', Math.abs(w.y - b.y)], ['b', Math.abs(w.y - (b.y + b.h))], ['l', Math.abs(w.x - b.x)], ['r', Math.abs(w.x - (b.x + b.w))]];
  return d.sort((a, z) => a[1] - z[1])[0][0];
};
const DIR: Record<Side, Pt> = { t: { x: 0, y: -1 }, b: { x: 0, y: 1 }, l: { x: -1, y: 0 }, r: { x: 1, y: 0 } };
const horiz = (s: Side) => s === 'l' || s === 'r';
/**
 * Right-angled route from point a (leaving side sa) to point b (entering side sb).
 * bend: a dragged position for the middle segment, used when the route has one.
 */
const sideRoute = (a: Pt, sa: Side, b: Pt, sb: Side, A: { x: number; y: number; w: number; h: number }, B: { x: number; y: number; w: number; h: number }, bend?: number): Pt[] => {
  const G = 20;
  const da = DIR[sa], db_ = DIR[sb];
  const ea = { x: a.x + da.x * G, y: a.y + da.y * G }; // a short stub straight out of each side
  const eb = { x: b.x + db_.x * G, y: b.y + db_.y * G };
  if (horiz(sa) && horiz(sb)) {
    // facing each other with any gap at all: straight across (or one step), however close the cards are
    const forward = (sa === 'r' && sb === 'l' && a.x < b.x) || (sa === 'l' && sb === 'r' && a.x > b.x);
    if (forward) {
      const lo = Math.min(a.x, b.x) + 10, hi = Math.max(a.x, b.x) - 10;
      const mid = Math.abs(b.x - a.x) >= 2 * G ? snap((a.x + b.x) / 2) : (a.x + b.x) / 2;
      const mx = bend !== undefined && bend >= lo && bend <= hi ? bend : mid;
      return [a, { x: mx, y: a.y }, { x: mx, y: b.y }, b];
    }
    if (sa === sb) {
      const mx = sa === 'r' ? Math.max(ea.x, eb.x) : Math.min(ea.x, eb.x);
      return [a, { x: mx, y: a.y }, { x: mx, y: b.y }, b];
    }
    // the sides face away from each other: go round through the gap between the cards (or below both)
    const gapTop = Math.min(A.y + A.h, B.y + B.h), gapBot = Math.max(A.y, B.y);
    const my = bend ?? (gapBot - gapTop >= 20 ? snap((gapTop + gapBot) / 2) : Math.max(A.y + A.h, B.y + B.h) + G);
    return [a, ea, { x: ea.x, y: my }, { x: eb.x, y: my }, eb, b];
  }
  if (!horiz(sa) && !horiz(sb)) {
    const forward = (sa === 'b' && sb === 't' && a.y < b.y) || (sa === 't' && sb === 'b' && a.y > b.y);
    if (forward) {
      const lo = Math.min(a.y, b.y) + 10, hi = Math.max(a.y, b.y) - 10;
      const mid = Math.abs(b.y - a.y) >= 2 * G ? snap((a.y + b.y) / 2) : (a.y + b.y) / 2;
      const my = bend !== undefined && bend >= lo && bend <= hi ? bend : mid;
      return [a, { x: a.x, y: my }, { x: b.x, y: my }, b];
    }
    if (sa === sb) {
      const my = sa === 'b' ? Math.max(ea.y, eb.y) : Math.min(ea.y, eb.y);
      return [a, { x: a.x, y: my }, { x: b.x, y: my }, b];
    }
    const gapL = Math.min(A.x + A.w, B.x + B.w), gapR = Math.max(A.x, B.x);
    const mx = bend ?? (gapR - gapL >= 20 ? snap((gapL + gapR) / 2) : Math.max(A.x + A.w, B.x + B.w) + G);
    return [a, ea, { x: mx, y: ea.y }, { x: mx, y: eb.y }, eb, b];
  }
  // one side horizontal, the other vertical: a single corner when it fits, else via the two stubs
  const corner = horiz(sa) ? { x: b.x, y: a.y } : { x: a.x, y: b.y };
  const okA = horiz(sa) ? Math.sign(corner.x - a.x) === da.x : Math.sign(corner.y - a.y) === da.y;
  const okB = horiz(sb) ? Math.sign(corner.x - b.x) === db_.x : Math.sign(corner.y - b.y) === db_.y;
  if (okA && okB) return [a, corner, b];
  return horiz(sa) ? [a, ea, { x: ea.x, y: eb.y }, eb, b] : [a, ea, { x: eb.x, y: ea.y }, eb, b];
};

/** lines a topic's note takes at width w (estimated: CJK characters ~12.5px, others ~6.8px at 12px) */
const noteLines = (note: string, w: number, max = NOTE_MAX) => {
  if (!plainText(note).trim()) return 0;
  const inner = Math.max(60, w - 30);
  let n = 0;
  let px = 0;
  const line = () => ((n += Math.max(1, Math.ceil(px / inner))), (px = 0));
  for (const r of parseRich(note.trim())) for (const ch of r.text) ch === '\n' ? line() : (px += /[\u2e80-\uffff]/.test(ch) ? 12.5 : r.b ? 7.3 : 6.8);
  line();
  return Math.min(max, n);
};
const minH = (k: CardKind) => (k === 'source' || isList(k) ? 160 : 100);

interface Box {
  id: string;
  card: Card;
  x: number;
  y: number;
  w: number;
  h: number;
  ref: string; // board record id
  bullets: CardLink[]; // output cards: incoming connections, listed as bullets
  clip?: boolean;
  head: number; // height above the content: HEAD, or HEAD_NONE without a title
  noteLines?: number; // topic cards: lines of the note, shown above the list
  listTop?: number; // where the list starts: under the title and the note
  cites?: TagLayout; // citations of the whole card: tags under the title and the note
  rowCites?: Map<string, TagLayout>; // citations of single entries
  rowTops?: number[]; // where each entry starts, from the top of the entries (they differ in height), and where the last one ends
  rowLines?: Map<string, string[]>; // the text of each entry, broken into lines
  bulletLines: string[][]; // the same for the listed cards
  listH: number; // height of that list
  imgH?: number; // picture cards: the picture's height
}
interface Pt {
  x: number;
  y: number;
}

const ARROWS: ['fwd' | 'back' | 'both' | 'none', string, string][] = [
  ['fwd', '→', '指向目标'],
  ['back', '←', '指向起点'],
  ['both', '↔', '双向'],
  ['none', '—', '无箭头'],
];

const HELP = (touch: boolean) => touch ? [
  t('点一下卡片：选中并显示工具条'),
  t('拖动已选中的卡片：移动；拖动其他地方：移动画面'),
  t('双指：缩放'),
  t('长按：打开菜单；长按空白处：新建卡片'),
  t('连线：点「连线」，再点另一张卡片'),
  t('多选：点「多选」，再逐张点卡片'),
  t('右下角 ↶：撤销'),
] : [
  t('滚轮：缩放　Shift+滚轮 / 触控板：平移'),
  t('拖动空白处：平移　双指：缩放'),
  t('双击空白处：新建卡片'),
  t('拖卡片右侧圆点：连线'),
  t('Shift+拖动 / Shift+点卡片：多选，拖动其中一张一起移动'),
  t('方向键：移动选中卡片（Shift 一次 5 格）'),
  t('Delete：删除选中的连线、注释框或注释卡片；其他卡片从白板移除'),
  t('Ctrl+Z：撤销　F：显示全部　0：100%　+ / -：缩放'),
];

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

/** line styles: from a source dashed in the source colour, into a list card dashed grey, between cards solid; red = refutes */
function styleOf(l: CardLink, from: Card, to: Card) {
  if (l.tone === 'refutes') return from.kind === 'source' ? { c: '#a9473f', w: 2, dash: '6 5', m: 'red' } : { c: '#a9473f', w: 2, m: 'redBig' };
  if (from.kind === 'source') return { c: typeOf('source').color, w: 2, dash: '6 5', m: 'green' };
  if (isList(to.kind)) return { c: '#a7a29a', w: 2, dash: '8 6', m: 'gray' };
  return { c: '#33363b', w: 2, m: 'darkBig' };
}

/**
 * Card network on a grid: source → understanding → output lanes, cards snap to the grid,
 * connections are drawn as right-angled lines into the exact row they feed.
 */
export default function GridBoard({
  netId,
  cards,
  links: allLinks,
  paperMap,
  selected,
  onSelect,
  onOpenPdf,
  focusNonce,
  filter,
  viewOnly = false,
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
  viewOnly?: boolean; // look only: drag to move around, tap a card to read it; nothing is changed
}) {
  // citations kept inside cards are tags, not lines: everything about lines below leaves them out
  const links = useMemo(() => allLinks.filter((l) => !l.inside), [allLinks]);
  const cites = useMemo(() => citesByPlace(allLinks, cards), [allLinks, cards]);
  const [citePop, setCitePop] = useState<{ card: string; row: string; at: DOMRect } | null>(null);
  /** a source card held over another card: letting go puts it inside, on that entry or on the whole card */
  const [takeTo, setTakeTo] = useState<{ card: string; row?: string } | null>(null);
  const showMenu = useMenu((s) => s.show);
  const types = useCardTypes((s) => s.types);
  const setStatus = useStore((s) => s.setStatus);
  // with the network they belong to: right after a switch the query still hands back the cards of the one before
  const found = useLiveQuery(async () => ({ netId, list: await db.boardCards.where('netId').equals(netId).toArray() }), [netId]);
  const placed = found?.netId === netId ? found.list : undefined;
  const wrapRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ x: 60, y: 60, k: 1 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const [dragPos, setDragPos] = useState<{ id: string; x: number; y: number } | null>(null);
  const [editing, setEditing] = useState<{ card: string; row?: string; text?: boolean } | null>(null);
  const [selLink, setSelLink] = useState<string | null>(null);
  const [connect, setConnect] = useState<{ from: string; fromRow?: string; a: Pt; b: Pt } | null>(null);
  const [dropHint, setDropHint] = useState(false);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [bendDrag, setBendDrag] = useState<{ id: string; v: number } | null>(null);
  const [sizeDrag, setSizeDrag] = useState<{ id: string; w: number; h: number } | null>(null);
  const [frameDrag, setFrameDrag] = useState<{ id: string; dx: number; dy: number } | null>(null);
  const [marquee, setMarquee] = useState<{ a: Pt; b: Pt } | null>(null);
  const [boxMode, setBoxMode] = useState(false);
  // several cards selected together (Shift/Ctrl-click, Shift/Ctrl-drag or the 多选 tool); dragging one moves them all
  const [multi, setMulti] = useState<Set<string>>(() => new Set());
  const [pickMode, setPickMode] = useState(false);
  // card edges resize only while Ctrl (⌘) is held, so they never get in the way of the connection points on the same edges
  const [sizeKey, setSizeKey] = useState(false);
  useEffect(() => {
    const on = (e: KeyboardEvent | PointerEvent) => setSizeKey(e.ctrlKey || e.metaKey);
    const off = () => setSizeKey(false);
    window.addEventListener('keydown', on), window.addEventListener('keyup', on), window.addEventListener('pointermove', on), window.addEventListener('blur', off);
    return () => (window.removeEventListener('keydown', on), window.removeEventListener('keyup', on), window.removeEventListener('pointermove', on), window.removeEventListener('blur', off));
  }, []);
  const [groupDrag, setGroupDrag] = useState<{ ids: Set<string>; dx: number; dy: number } | null>(null);
  /** a card kind picked in the toolbar: the next click on the board puts a new card of that kind there */
  const [placing, setPlacing] = useState<CardKind | null>(null);
  /** export: drag a box over the board to save that area as a PNG */
  const [exportSel, setExportSel] = useState(false);
  const [ghost, setGhost] = useState<Pt | null>(null);
  const [editFrame, setEditFrame] = useState<string | null>(null);
  const [selFrame, setSelFrame] = useState<string | null>(null);
  // look-only: branches opened / folded just for this look, not saved
  const [viewFold, setViewFold] = useState<Map<string, boolean>>(() => new Map());
  const panned = useRef(false); // the press just ended moved the board: its click is not a tap
  useEffect(() => {
    setViewFold(new Map());
    if (!viewOnly) return;
    setEditing(null), setSelLink(null), setPlacing(null), setGhost(null), setBoxMode(false), setPickMode(false), setMulti(new Set()), setEditFrame(null), setSelFrame(null);
  }, [viewOnly, netId]);
  // ---- fingers (and the Apple Pencil): the board shows its touch tools while they are in use, a mouse switches back ----
  const [touch, setTouch] = useState(() => matchMedia('(pointer: coarse)').matches);
  const touchRef = useRef(touch);
  touchRef.current = touch;
  const isTouch = (e: { pointerType?: string }) => e.pointerType === 'touch' || e.pointerType === 'pen';
  const eatUntil = useRef(0); // the press just handled must not also click whatever has appeared under the finger
  useEffect(() => {
    const down = (e: PointerEvent) => ((eatUntil.current = 0), (touchRef.current = isTouch(e)), setTouch(isTouch(e)));
    const up = () => void (eatUntil.current > performance.now() && (eatUntil.current = performance.now() + 600));
    const eat = (e: MouseEvent) => void (eatUntil.current > performance.now() && (e.preventDefault(), e.stopPropagation()));
    window.addEventListener('pointerdown', down, true), window.addEventListener('pointerup', up, true);
    window.addEventListener('mousedown', eat, true), window.addEventListener('click', eat, true);
    return () => (window.removeEventListener('pointerdown', down, true), window.removeEventListener('pointerup', up, true), window.removeEventListener('mousedown', eat, true), window.removeEventListener('click', eat, true));
  }, []);
  /** 连线 in the card's toolbar: the next card tapped is joined to this one */
  const [linkFrom, setLinkFrom] = useState<string | null>(null);
  /** 大小 in the card's toolbar: the card with large handles */
  const [resizing, setResizing] = useState<string | null>(null);
  useEffect(() => (setLinkFrom(null), setResizing(null)), [viewOnly, netId, touch]);
  useEffect(() => setResizing(null), [selected]);
  const primeKeyboard = () => touchRef.current && holdKeyboard();
  const hold = (e: React.PointerEvent) => !viewOnly && !isTouch(e) && e.stopPropagation();

  // ---- frames: boxes drawn around some cards, with a note; moving one moves the cards inside ----
  const frames = useMemo(() => (placed ?? []).filter((b) => b.ref.startsWith('f:')).map((b) => (frameDrag?.id === b.id ? { ...b, x: b.x + frameDrag.dx, y: b.y + frameDrag.dy } : sizeDrag?.id === b.id ? { ...b, w: sizeDrag.w, h: sizeDrag.h } : b)), [placed, frameDrag, sizeDrag]);
  // annotation frames can be the end of a line too: the same box shape as a card, with a stand-in card
  const frameBoxes = useMemo(() => {
    const out = new Map<string, Box>();
    for (const f of frames) out.set(f.id, { id: f.id, card: { id: f.id, kind: 'frame' as CardKind, title: f.text ?? '', rows: [], note: '', createdAt: 0, updatedAt: 0 }, x: f.x, y: f.y, w: f.w ?? 200, h: f.h ?? 120, ref: f.id, bullets: [], bulletLines: [], listH: 0, head: HEAD });
    return out;
  }, [frames]);
  /** the frame whose edge (or title bar) is at world point w: a line dropped there snaps to the frame; deeper inside stays free for new cards */
  const frameAt = (w: Pt) => {
    const M = 14;
    const near = (f: Box) => w.x >= f.x - M && w.x <= f.x + f.w + M && w.y >= f.y - M && w.y <= f.y + f.h + M && (w.y <= f.y + 32 || w.x <= f.x + M || w.x >= f.x + f.w - M || w.y >= f.y + f.h - M);
    return [...frameBoxes.values()].filter(near).sort((a, z) => a.w * a.h - z.w * z.h)[0]?.id;
  };
  const anyBox = (id: string) => boxes.get(id) ?? frameBoxes.get(id);
  const inFrame = useMemo(() => {
    const m = new Map<string, string>(); // card id → the smallest frame holding it
    const fs = (placed ?? []).filter((b) => b.ref.startsWith('f:')).sort((a, b) => (b.w ?? 0) * (b.h ?? 0) - (a.w ?? 0) * (a.h ?? 0));
    for (const b of placed ?? []) {
      if (!b.ref.startsWith('c:')) continue;
      for (const f of fs) if (b.x >= f.x && b.y >= f.y && b.x < f.x + (f.w ?? 0) && b.y < f.y + (f.h ?? 0)) m.set(b.ref.slice(2), f.id);
    }
    return m;
  }, [placed]);

  // ---- geometry: every size is fixed, so lines can point at single rows ----
  // ---- branches: a card's branch is the cards under it (what feeds or is listed in it, and on down); it can be folded away ----
  const branch = useMemo(() => {
    const onBoard = new Set((placed ?? []).filter((b) => b.ref.startsWith('c:')).map((b) => b.ref.slice(2)));
    const kids = new Map<string, string[]>();
    for (const l of links) {
      const f = cards.get(l.from), to = cards.get(l.to);
      if (!f || !to || !onBoard.has(f.id) || !onBoard.has(to.id)) continue;
      // a branch is what a card points to: folding a card hides the cards its lines lead to (and what they lead to)
      kids.set(f.id, [...(kids.get(f.id) ?? []), to.id]);
    }
    const under = (id: string) => {
      const seen = new Set<string>();
      const stack = [...(kids.get(id) ?? [])];
      while (stack.length) {
        const x = stack.pop()!;
        if (x === id || seen.has(x)) continue;
        seen.add(x);
        stack.push(...(kids.get(x) ?? []));
      }
      return seen;
    };
    const folded = (placed ?? []).filter((b) => b.ref.startsWith('c:') && ((viewOnly ? viewFold.get(b.id) : undefined) ?? b.collapsed)).map((b) => b.ref.slice(2));
    const hidden = new Set<string>();
    for (const id of folded) if (!hidden.has(id)) for (const x of under(id)) hidden.add(x);
    return { under, hidden, folded: new Set(folded) };
  }, [placed, links, cards, viewOnly, viewFold]);

  /** the address a card links to: its own, or for a paper's source card the paper's web address or DOI */
  const cardUrl = (c: Card): string | undefined => {
    const p = c.kind === 'source' && c.paperId ? paperMap.get(c.paperId) : undefined;
    if (p) return safeUrl(p.url) ?? (p.doi ? 'https://doi.org/' + p.doi.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '') : undefined) ?? safeUrl(c.url);
    return safeUrl(c.url);
  };
  /** the entry being written: its card grows with it */
  const [rowDraft, setRowDraft] = useState<{ row: string; text: string } | null>(null);
  const [fontsAt, setFontsAt] = useState(0);
  useEffect(() => {
    const again = () => (forgetLines(), setFontsAt((n) => n + 1));
    document.fonts?.addEventListener('loadingdone', again);
    return () => document.fonts?.removeEventListener('loadingdone', again);
  }, []);
  const boxes = useMemo(() => {
    const out = new Map<string, Box>();
    for (const b of placed ?? []) {
      if (!b.ref.startsWith('c:')) continue;
      const card = cards.get(b.ref.slice(2));
      if (!card || branch.hidden.has(card.id)) continue;
      // a topic lists the topics it links to (topic A → topic B: B is listed in A), and the citations and notes linked into it;
      // knowledge cards linked into it are shown by their line alone
      const listedIn = (l: CardLink) => { const f = cards.get(l.from), to = cards.get(l.to); return !!f && !!to && typeOf(f.kind).id !== 'card' && (isList(f.kind) && isList(to.kind) ? l.from : l.to) === card.id; };
      const only = isTitleOnly(card);
      const bullets = isList(card.kind) && !only ? links.filter(listedIn).sort((a, b) => a.createdAt - b.createdAt) : [];
      const info = card.kind === 'source' && card.paperId ? INFO : 0;
      const txt = isText(card);
      const img = isImg(card);
      const sz = sizeDrag?.id === card.id ? sizeDrag : b;
      const inner = (sz.w ?? cardW(card.kind)) - 14;
      const tagsOf = (row: string) => cites.get(card.id + '|' + row)?.map((l) => ({ l, text: citeLabel(l, cards, paperMap) }));
      // entries not shown (text or picture form): their citations count for the whole card
      const whole = only ? [] : [...(tagsOf('') ?? []), ...(showsRows(card) ? [] : card.rows.flatMap((r) => tagsOf(r.id) ?? []))];
      const cardTags = whole.length ? layoutTags(whole, inner - 8, 3) : undefined;
      const citeH = cardTags ? cardTags.lines * CITE_H + 6 : 0;
      const rowCites = new Map<string, TagLayout>();
      const rowTops: number[] = [];
      const rowLines = new Map<string, string[]>();
      let rowsH = 0, extra = 0;
      const bulletLines = bullets.map((l) => { const o = cards.get(l.from === card.id ? l.to : l.from); return breakLines(o?.title || kindLabel(o?.kind ?? ''), 11.5, inner - 14); });
      const listH = bullets.length ? 20 + bulletLines.reduce((s, x) => s + BULLET + (x.length - 1) * LINE, 0) : 0;
      if (showsRows(card)) {
        for (const r of card.rows) {
          const its = tagsOf(r.id);
          const text = rowDraft?.row === r.id ? rowDraft.text : r.text;
          const lay = its && layoutRow(text, its, inner - 22);
          const lines = breakLines(text, 12, inner - 22 - (!lay && r.page ? textWidth('p.' + r.page, 10.5) + 6 : 0));
          rowLines.set(r.id, lines);
          if (lay) rowCites.set(r.id, lay);
          rowTops.push(rowsH);
          rowsH += ROW + (lines.length - 1) * LINE + (lay && !lay.inline ? CITE_H : 0);
          extra += (lines.length - 1) * LINE;
        }
        rowTops.push(rowsH);
        rowsH += ROW;
      }
      const imgH = img ? imageHeight(card, sz.w ?? cardW(card.kind)) : 0;
      const nl = only ? 0 : card.kind === 'topic' ? noteLines(card.note ?? '', sz.w ?? cardW(card.kind)) : txt ? Math.max(2, noteLines(card.note ?? '', sz.w ?? cardW(card.kind), TEXT_MAX)) : 0;
      const noteH = nl ? nl * NOTE_LINE + 12 : 0;
      const urlH = !only && cardUrl(card) ? URL_H : 0;
      const body = listH + info + rowsH + noteH + citeH + urlH + (img ? imgH + 8 : 0) + 8;
      const head = card.noTitle && !only ? HEAD_NONE : HEAD;
      const titleH = only ? noteLines(card.title || ' ', (sz.w ?? cardW(card.kind)) * 0.75, 4) * 24 + 36 : 0; // ~16px text: 3/4 of the 12px estimate per line
      const need = Math.ceil(Math.max(only ? Math.max(80, titleH) : card.noTitle || img ? 40 : minH(card.kind), only ? 0 : head + body) / GRID) * GRID;
      // a height set by hand that had room for the entries when they were one line each grows with them
      extra += listH ? listH - 20 - bullets.length * BULLET : 0;
      const set = sz.h ? Math.max(head + 20, snap(sz.h)) : need;
      const h = set < need && set >= need - Math.ceil(extra / GRID) * GRID ? need : set;
      const fd = frameDrag && inFrame.get(card.id) === frameDrag.id ? frameDrag : null;
      const p = dragPos?.id === card.id ? dragPos : groupDrag?.ids.has(card.id) ? { x: b.x + groupDrag.dx, y: b.y + groupDrag.dy } : fd ? { x: b.x + fd.dx, y: b.y + fd.dy } : b;
      out.set(card.id, { id: card.id, card, x: p.x, y: p.y, w: sz.w ?? cardW(card.kind), h, ref: b.id, bullets, clip: h < need, noteLines: nl, listTop: head + noteH + citeH, head, imgH, cites: cardTags, rowCites, rowTops, rowLines, bulletLines, listH });
    }
    return out;
  }, [placed, cards, links, cites, dragPos, groupDrag, types, sizeDrag, frameDrag, inFrame, branch, paperMap, rowDraft, fontsAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const rowH = (b: Box, rowId: string) => {
    const i = b.card.rows.findIndex((r) => r.id === rowId), at = b.rowTops;
    return at && i >= 0 && at[i + 1] !== undefined ? at[i + 1] - at[i] : ROW;
  };
  /** entries of more than one line: their height on the page */
  const tall = (b: Box, rowId: string) => ((b.rowLines?.get(rowId)?.length ?? 1) > 1 ? { height: rowH(b, rowId) - 2 } : undefined);
  const rowY = (b: Box, rowId?: string) => {
    if (!rowId || isText(b.card) || isImg(b.card)) return null;
    const i = b.card.rows.findIndex((r) => r.id === rowId);
    if (i < 0) return null;
    const base = b.head + (b.cites ? b.cites.lines * CITE_H + 6 : 0) + b.listH + (b.card.kind === 'source' && b.card.paperId ? INFO : 0);
    return Math.min(b.y + base + (b.rowTops?.[i] ?? i * ROW) + ROW / 2, b.y + b.h - 10);
  };

  // ---- drag a line's middle segment / a card's corner ----
  const bendDown = (e: React.PointerEvent, l: CardLink, vertical: boolean) => {
    if (viewOnly) return;
    e.stopPropagation();
    if (e.button !== 0) return;
    const pick = () => (setSelLink(l.id), setSelFrame(null), onSelect(null));
    const held = (x: number, y: number) => linkMenu(pressAt(x, y), l);
    if (isTouch(e) && selLink !== l.id) return touchPan(e, () => !linkFrom && pick(), held);
    pick();
    let v: number | undefined;
    track(
      e,
      (ev) => {
        const w = toWorld(ev.clientX, ev.clientY);
        v = snap(vertical ? w.y : w.x);
        setBendDrag({ id: l.id, v });
      },
      async (_ev, moved) => {
        if (moved && v !== undefined) await setLink(l.id, { bends: { ...(l.bends ?? {}), [netId]: v } });
        setBendDrag(null);
      },
      held,
    );
  };
  const sizeDown = (e: React.PointerEvent, b: { id: string; x: number; y: number; w: number; h: number }, recId = (b as Box).ref ?? b.id, axis: 'xy' | 'x' | 'y' = 'xy') => {
    if (viewOnly) return;
    e.stopPropagation();
    e.preventDefault();
    const k = viewRef.current.k;
    let last = { w: b.w, h: b.h };
    track(
      e,
      (ev) => {
        last = {
          w: axis === 'y' ? b.w : Math.max(140, snap(b.w + (ev.clientX - e.clientX) / k)),
          h: axis === 'x' ? b.h : Math.max(60, snap(b.h + (ev.clientY - e.clientY) / k)),
        };
        setSizeDrag({ id: (b as Box).card ? b.id : recId, ...last });
      },
      async (_ev, moved) => {
        if (moved) (await remember('boardCards', [recId]), await db.boardCards.update(recId, last));
        setSizeDrag(null);
      },
    );
  };
  const frameDown = (e: React.PointerEvent, id: string) => {
    if (viewOnly) return;
    if (e.button !== 0 || (e.target as HTMLElement).closest('input, button')) return;
    e.stopPropagation();
    const pick = () => (setSelFrame(id), setSelLink(null), onSelect(null));
    const held = (x: number, y: number) => frameMenu(pressAt(x, y), id);
    if (isTouch(e) && (linkFrom || selFrame !== id)) return touchPan(e, () => (linkFrom ? void linkTo(id) : pick()), held);
    wrapRef.current?.focus({ preventScroll: true });
    pick();
    const k = viewRef.current.k;
    let d = { dx: 0, dy: 0 };
    track(
      e,
      (ev) => ((d = { dx: snap((ev.clientX - e.clientX) / k), dy: snap((ev.clientY - e.clientY) / k) }), setFrameDrag({ id, ...d })),
      async (_ev, moved) => {
        if (moved && (d.dx || d.dy)) {
          const f = placed?.find((x) => x.id === id);
          const inside = [...inFrame].filter(([, fid]) => fid === id).map(([cid]) => cid);
          await remember('boardCards', [id, ...inside.map((cid) => netId + '|c:' + cid)]);
          await db.transaction('rw', db.boardCards, async () => {
            if (f) await db.boardCards.update(id, { x: f.x + d.dx, y: f.y + d.dy });
            for (const cid of inside) {
              const b = placed?.find((x) => x.ref === 'c:' + cid);
              if (b) await db.boardCards.update(b.id, { x: b.x + d.dx, y: b.y + d.dy });
            }
          });
        }
        setFrameDrag(null);
      },
      held,
    );
  };
  const frameMenu = (e: React.MouseEvent, id: string) => {
    e.preventDefault();
    e.stopPropagation();
    showMenu(e, [
      { label: t('编辑注释'), onClick: () => setEditFrame(id) },
      { label: hlOf(id) ? t('取消高亮') : t('高亮'), onClick: () => setFrameLook(id, { highlight: hlOf(id) ? undefined : true }) },
      { divider: true, label: '' },
      { label: t('默认颜色'), onClick: () => setFrameLook(id, { color: undefined }) },
      ...Object.keys(FRAME_COLORS).map((k) => ({ label: '● ' + t(FRAME_NAMES[k]), onClick: () => setFrameLook(id, { color: k }) })),
      { divider: true, label: '' },
      { label: t('删除注释框（卡片保留）'), danger: true, onClick: () => dropFrame(id) },
    ]);
  };
  const hlOf = (id: string) => !!placed?.find((x) => x.id === id)?.highlight;
  const setFrameLook = async (id: string, ch: { color?: string; highlight?: boolean }) => (await remember('boardCards', [id]), db.boardCards.update(id, ch));
  const renderFrame = (f: { id: string; x: number; y: number; w?: number; h?: number; text?: string; color?: string; highlight?: boolean }) => (
    <div key={f.id} className={'gb-frame' + (selFrame === f.id ? ' sel' : '') + (f.color && FRAME_COLORS[f.color] ? ' tinted' : '') + (f.highlight ? ' hl' : '')} style={{ left: f.x, top: f.y, width: f.w, height: f.h, ['--fc' as string]: (f.color && FRAME_COLORS[f.color]) || '#8a847a', ['--tc' as string]: (f.color && FRAME_COLORS[f.color]) || '#8a847a' }}>
      <div className="gb-frame-bar" onPointerDown={(e) => frameDown(e, f.id)} onDoubleClick={(e) => (e.stopPropagation(), setEditFrame(f.id))} onContextMenu={(e) => frameMenu(e, f.id)} title={t('拖动移动整组；双击编辑注释；右键删除')}>
        {editFrame === f.id ? (
          <InlineEdit value={f.text ?? ''} placeholder={t('写一句注释…')} onDone={(v) => (setEditFrame(null), v !== null && db.boardCards.update(f.id, { text: v.trim() }))} />
        ) : (
          <span>{f.text || <i className="gb-ph">{t('双击写注释')}</i>}</span>
        )}
        {selFrame === f.id && editFrame !== f.id && (
          <span className="gb-frame-look" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
            <button className={'gb-fc none' + (!f.color ? ' on' : '')} title={t('默认颜色')} onClick={() => setFrameLook(f.id, { color: undefined })} />
            {Object.entries(FRAME_COLORS).map(([k, c]) => (
              <button key={k} className={'gb-fc' + (f.color === k ? ' on' : '')} style={{ background: c }} title={t(FRAME_NAMES[k])} onClick={() => setFrameLook(f.id, { color: k })} />
            ))}
            <button className={'gb-fhl' + (f.highlight ? ' on' : '')} title={f.highlight ? t('取消高亮') : t('高亮')} onClick={() => setFrameLook(f.id, { highlight: f.highlight ? undefined : true })}>★</button>
          </span>
        )}
        {selFrame === f.id && editFrame !== f.id && (
          <button className="gb-frame-del" title={t('删除注释框（卡片保留）') + ' (Delete)'} onPointerDown={(e) => e.stopPropagation()} onClick={() => dropFrame(f.id)}>
            ✕
          </button>
        )}
      </div>
      {(['t', 'r', 'b', 'l'] as const).map((side) => (
        <span key={side} className={'gb-handle s-' + side} title={t('拖到卡片上连线；拖到空白处新建卡片')} onPointerDown={(e) => handleDown(e, f.id, undefined, side)} />
      ))}
      <span className="gb-fsize-r" title={t('按住 Ctrl 拖动调整宽度')} onPointerDown={(e) => sizeDown(e, { id: f.id, x: f.x, y: f.y, w: f.w ?? 200, h: f.h ?? 120 }, f.id, 'x')} />
      <span className="gb-fsize-b" title={t('按住 Ctrl 拖动调整高度')} onPointerDown={(e) => sizeDown(e, { id: f.id, x: f.x, y: f.y, w: f.w ?? 200, h: f.h ?? 120 }, f.id, 'y')} />
      <span className="gb-frame-size" onPointerDown={(e) => sizeDown(e, { id: f.id, x: f.x, y: f.y, w: f.w ?? 200, h: f.h ?? 120 }, f.id)} />
    </div>
  );

  // ---- undo: every board change first remembers the records it touches ----
  const undoStack = useRef<(() => Promise<unknown>)[]>([]);
  const remember = async (table: 'boardCards' | 'cardLinks', ids: string[]) => {
    const tbl = db[table] as unknown as { bulkGet: (k: string[]) => Promise<unknown[]>; put: (r: unknown) => Promise<unknown>; delete: (k: string) => Promise<unknown> };
    const old = await tbl.bulkGet(ids);
    undoStack.current.push(() => db.transaction('rw', db[table], () => Promise.all(ids.map((id, i) => (old[i] ? tbl.put(old[i]) : tbl.delete(id))))));
    if (undoStack.current.length > 60) undoStack.current.shift();
  };
  const undo = async () => {
    const fn = undoStack.current.pop();
    const st = useStore.getState();
    if (!fn) return st.setStatus(t('没有可撤销的操作')), setTimeout(() => st.setStatus(''), 1500);
    await fn();
    st.setStatus(t('已撤销')), setTimeout(() => st.setStatus(''), 1500);
  };
  const dropFrame = async (id: string) => {
    const ls = links.filter((l) => l.from === id || l.to === id).map((l) => l.id);
    if (ls.length) (await remember('cardLinks', ls), await db.cardLinks.bulkDelete(ls));
    await remember('boardCards', [id]), setSelFrame(null), await db.boardCards.delete(id);
  };
  // note cards belong to the board they annotate: Delete removes them for good (undoable)
  const dropNote = async (id: string) => {
    const [card, ls, bs] = await Promise.all([db.cards.get(id), db.cardLinks.filter((l) => l.from === id || l.to === id).toArray(), db.boardCards.filter((b) => b.ref === 'c:' + id).toArray()]);
    if (!card) return;
    await deleteCard(id);
    onSelect(null);
    undoStack.current.push(() => db.transaction('rw', db.cards, db.cardLinks, db.boardCards, async () => (await db.cards.put(card), await db.cardLinks.bulkPut(ls), await db.boardCards.bulkPut(bs))));
  };
  const dropLink = async (id: string) => (await remember('cardLinks', [id]), deleteLink(id));
  const setLink = async (id: string, ch: Partial<CardLink>) => (await remember('cardLinks', [id]), updateLink(id, ch));
  const unplace = async (cardId: string) => (await remember('boardCards', [netId + '|c:' + cardId]), removeFromBoard(netId, cardId));

  // ---- view ----
  const fit = () => {
    const el = wrapRef.current;
    const bs = [...boxes.values()];
    if (!el || !bs.length) return;
    const minX = Math.min(...bs.map((b) => b.x)) - 40,
      minY = Math.min(...bs.map((b) => b.y)) - 40,
      maxX = Math.max(...bs.map((b) => b.x + b.w)) + 40,
      maxY = Math.max(...bs.map((b) => b.y + b.h)) + 40;
    const k = Math.min(1, Math.max(0.2, Math.min(el.clientWidth / (maxX - minX), el.clientHeight / (maxY - minY))));
    setView({ k, x: (el.clientWidth - (maxX - minX) * k) / 2 - minX * k, y: Math.max(10, (el.clientHeight - (maxY - minY) * k) / 2) - minY * k });
  };
  // a network opens where it was last looked at; the first time, or when nothing would be in sight, all of it is shown
  const fitted = useRef<string | null>(null);
  const toShow = useRef(false); // a card was asked for before the board had its cards
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!placed || !el?.clientWidth || fitted.current === netId) return;
    if (!boxes.size && placed.some((b) => b.ref.startsWith('c:'))) return; // the cards themselves are still loading
    fitted.current = netId;
    const v = loadView(netId, el.clientWidth, el.clientHeight);
    const seen = v && (!boxes.size || [...boxes.values()].some((b) => b.x * v.k + v.x < el.clientWidth && (b.x + b.w) * v.k + v.x > 0 && b.y * v.k + v.y < el.clientHeight && (b.y + b.h) * v.k + v.y > 0));
    if (seen) setView((viewRef.current = v));
    else if (boxes.size) fit();
    else setView({ x: 60, y: 60, k: 1 });
    if (seen && toShow.current) showSelected();
    toShow.current = false;
  }, [placed, netId, boxes]); // eslint-disable-line react-hooks/exhaustive-deps
  const keepView = () => {
    const el = wrapRef.current;
    if (el && fitted.current === netId) saveView(netId, viewRef.current, el.clientWidth, el.clientHeight);
  };
  useEffect(keepView, [view]); // eslint-disable-line react-hooks/exhaustive-deps
  // a side panel folded or opened: the board has another width, and what is in its middle changes
  const keepRef = useRef(keepView);
  keepRef.current = keepView;
  useEffect(() => {
    const ro = new ResizeObserver(() => keepRef.current());
    ro.observe(wrapRef.current!);
    return () => ro.disconnect();
  }, []);

  const showSelected = () => {
    const b = selected ? boxes.get(selected) : null;
    const el = wrapRef.current;
    if (!b || !el) return;
    const v = viewRef.current;
    const sx = b.x * v.k + v.x,
      sy = b.y * v.k + v.y;
    if (sx > 20 && sy > 20 && sx + b.w * v.k < el.clientWidth - 20 && sy + Math.min(b.h, 300) * v.k < el.clientHeight - 20) return;
    const k = Math.max(v.k, 0.6);
    setView({ k, x: el.clientWidth / 2 - (b.x + b.w / 2) * k, y: el.clientHeight / 3 - b.y * k });
  };
  useEffect(() => {
    if (fitted.current === netId) showSelected();
    else toShow.current = !!selected;
  }, [focusNonce]); // eslint-disable-line react-hooks/exhaustive-deps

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
      // mouse wheel and trackpad pinch zoom at the pointer; trackpad two-finger scroll and Shift+wheel pan
      const mouseWheel = !e.shiftKey && e.deltaX === 0 && (e.deltaMode === 1 || Math.abs(e.deltaY) >= 40);
      if (e.ctrlKey || e.metaKey) zoomAt(viewRef.current.k * Math.exp(-e.deltaY * 0.004), e.clientX - r.left, e.clientY - r.top);
      else if (mouseWheel) zoomAt(viewRef.current.k * Math.exp(-Math.sign(e.deltaY) * Math.min(Math.abs(e.deltaY * (e.deltaMode === 1 ? 33 : 1)), 120) * 0.0015), e.clientX - r.left, e.clientY - r.top);
      else setView((v) => ({ ...v, x: v.x - (e.shiftKey ? e.deltaY : e.deltaX), y: v.y - (e.shiftKey ? 0 : e.deltaY) }));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // two fingers on the board: pinch to zoom, move to pan
  const pinch = useRef<{ d: number; wx: number; wy: number; k: number } | null>(null);
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const pinched = useRef(false); // this touch became a two-finger one: lifting the fingers is not a tap
  useEffect(() => {
    const el = wrapRef.current!;
    const pts = touches.current;
    const state = () => {
      const [a, b] = [...pts.values()];
      const r = el.getBoundingClientRect();
      return { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2 - r.left, my: (a.y + b.y) / 2 - r.top };
    };
    const down = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 1) pinched.current = false;
      if (pts.size === 2) {
        pinched.current = true;
        const n = state(), v = viewRef.current;
        pinch.current = { d: n.d || 1, wx: (n.mx - v.x) / v.k, wy: (n.my - v.y) / v.k, k: v.k }; // the world point under the fingers stays put
        dropDrag();
      }
    };
    const move = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const p = pinch.current;
      if (!p || pts.size < 2) return;
      const n = state();
      const k = Math.min(2, Math.max(0.15, p.k * (n.d / p.d)));
      setView({ k, x: n.mx - p.wx * k, y: n.my - p.wy * k });
    };
    const up = (e: PointerEvent) => {
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch.current = null;
    };
    el.addEventListener('pointerdown', down, true);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => (el.removeEventListener('pointerdown', down, true), window.removeEventListener('pointermove', move), window.removeEventListener('pointerup', up), window.removeEventListener('pointercancel', up));
  }, []);

  // a second finger, or the system taking the touch over, ends a drag without saving it
  const endTrack = useRef<(() => void) | null>(null);
  const dropDrag = () => {
    endTrack.current?.();
    setDragPos(null), setGroupDrag(null), setFrameDrag(null), setBendDrag(null), setSizeDrag(null), setConnect(null), setEndDrag(null), setMarquee(null);
  };
  /** follow a press; with `held`, a finger resting in place opens what a right click would */
  const track = (e: React.PointerEvent, move: (ev: PointerEvent) => void, up: (ev: PointerEvent, moved: boolean) => void, held?: (x: number, y: number) => void) => {
    if (pinch.current) return dropDrag(); // this press is the second finger
    if (isTouch(e)) useMenu.getState().hide();
    const sx = e.clientX,
      sy = e.clientY;
    let moved = false;
    const timer = held && isTouch(e) ? setTimeout(() => (dropDrag(), (eatUntil.current = performance.now() + 60000), held(sx, sy)), 500) : undefined;
    const mv = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId || pinch.current) return;
      if (!moved && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > (isTouch(e) ? 8 : 3)) (moved = true), clearTimeout(timer); // a finger is never quite still
      if (moved) move(ev);
    };
    const u = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      stop();
      up(ev, moved);
    };
    const gone = (ev: PointerEvent) => ev.pointerId === e.pointerId && dropDrag();
    const stop = () => {
      clearTimeout(timer);
      window.removeEventListener('pointermove', mv), window.removeEventListener('pointerup', u), window.removeEventListener('pointercancel', gone);
      if (endTrack.current === stop) endTrack.current = null;
    };
    window.addEventListener('pointermove', mv), window.addEventListener('pointerup', u), window.addEventListener('pointercancel', gone);
    endTrack.current = stop;
  };
  /** a finger on something not selected yet: dragging moves the board, a tap picks it */
  const touchPan = (e: React.PointerEvent, tap: () => void, held?: (x: number, y: number) => void) => {
    wrapRef.current?.focus({ preventScroll: true });
    const v0 = viewRef.current;
    track(
      e,
      (ev) => setView((v) => ({ ...v, x: v0.x + ev.clientX - e.clientX, y: v0.y + ev.clientY - e.clientY })),
      (_ev, moved) => ((eatUntil.current = performance.now() + 600), !moved && tap()),
      held,
    );
  };
  /** a long press stands in for a right click at that point */
  const pressAt = (x: number, y: number) => ({ clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} }) as unknown as React.MouseEvent;
  const isUi = (el: EventTarget) => !!(el as HTMLElement).closest('.gb-card, .gb-tools, .gb-frame-bar, .gb-frame-size, .gb-bend, .gb-end, .gb-linkbar, .gb-zoom, .gb-hit, .gb-tag, .gb-cardbar, .gb-tsize');

  const bgDown = (e: React.PointerEvent) => {
    if (viewOnly) {
      // anywhere on the board, cards included: drag moves the view, a tap shows the card's details
      const el = e.target as HTMLElement;
      if (e.button !== 0 || el.closest('.gb-zoom, .gb-export-layer, .gb-export-hint, .gb-lightbox')) return;
      wrapRef.current?.focus({ preventScroll: true });
      const v0 = viewRef.current;
      panned.current = false;
      track(
        e,
        (ev) => ((panned.current = true), setView((v) => ({ ...v, x: v0.x + ev.clientX - e.clientX, y: v0.y + ev.clientY - e.clientY }))),
        (_ev, moved) => !moved && !pinched.current && !el.closest('a, button, .gb-bullets li') && onSelect(el.closest('[data-card]')?.getAttribute('data-card') ?? null),
      );
      return;
    }
    if (e.button !== 0 || isUi(e.target)) return;
    wrapRef.current?.focus({ preventScroll: true });
    if (placing) {
      const kind = placing;
      const v0 = viewRef.current;
      track(
        e,
        (ev) => setView((v) => ({ ...v, x: v0.x + ev.clientX - e.clientX, y: v0.y + ev.clientY - e.clientY })), // dragging still pans
        async (ev, moved) => {
          if (moved) return;
          const w = toWorld(ev.clientX, ev.clientY);
          setPlacing(null), setGhost(null);
          primeKeyboard();
          await newCardAt(kind, snap(w.x - cardW(kind) / 2), snap(w.y - 20));
        },
      );
      return;
    }
    if (pickMode || ((e.shiftKey || e.ctrlKey || e.metaKey) && !boxMode)) {
      const a = toWorld(e.clientX, e.clientY);
      setMarquee({ a, b: a });
      let last = a;
      const keep = e.shiftKey || e.ctrlKey || e.metaKey ? new Set(multi.size ? multi : selected && boxes.has(selected) ? [selected] : []) : new Set<string>();
      track(
        e,
        (ev) => ((last = toWorld(ev.clientX, ev.clientY)), setMarquee({ a, b: last })),
        (_ev, moved) => {
          setMarquee(null);
          setPickMode(false);
          if (!moved) return void (setMulti(new Set()), onSelect(null));
          const x1 = Math.min(a.x, last.x), x2 = Math.max(a.x, last.x), y1 = Math.min(a.y, last.y), y2 = Math.max(a.y, last.y);
          const hit = [...boxes.values()].filter((b) => b.x < x2 && b.x + b.w > x1 && b.y < y2 && b.y + b.h > y1).map((b) => b.id);
          const next = new Set([...keep, ...hit]);
          setMulti(next.size > 1 ? next : new Set());
          setSelLink(null), setSelFrame(null);
          onSelect(next.size ? [...next].pop()! : null);
        },
      );
      return;
    }
    if (boxMode) {
      const a = toWorld(e.clientX, e.clientY);
      setMarquee({ a, b: a });
      let last = a;
      track(
        e,
        (ev) => ((last = toWorld(ev.clientX, ev.clientY)), setMarquee({ a, b: last })),
        async (_ev, moved) => {
          setMarquee(null);
          setBoxMode(false);
          if (!moved) return;
          const x1 = Math.min(a.x, last.x), x2 = Math.max(a.x, last.x), y1 = Math.min(a.y, last.y), y2 = Math.max(a.y, last.y);
          const hit = [...boxes.values()].filter((b) => b.x < x2 && b.x + b.w > x1 && b.y < y2 && b.y + b.h > y1);
          if (!hit.length) return;
          const fx = Math.min(...hit.map((b) => b.x)) - GRID, fy = Math.min(...hit.map((b) => b.y)) - GRID * 2;
          const fw = Math.max(...hit.map((b) => b.x + b.w)) + GRID - fx, fh = Math.max(...hit.map((b) => b.y + b.h)) + GRID - fy;
          setEditFrame(await addFrame(netId, fx, fy, fw, fh));
        },
      );
      return;
    }
    const v0 = viewRef.current;
    track(
      e,
      (ev) => setView((v) => ({ ...v, x: v0.x + ev.clientX - e.clientX, y: v0.y + ev.clientY - e.clientY })),
      (_ev, moved) => !moved && (linkFrom ? setLinkFrom(null) : (onSelect(null), setSelLink(null), setSelFrame(null), setMulti(new Set()))),
      (x, y) => newMenu(pressAt(x, y)),
    );
  };

  const newCardAt = async (kind: CardKind, x: number, y: number, from?: { id: string; row?: string; side?: Side }) => {
    const id = await createCard(kind);
    await placeCard(netId, id, x, y);
    if (from) await linkCards(from.id, id, { fromRow: from.row, fromSide: from.side, toSide: from.side ? ({ t: 'b', b: 't', l: 'r', r: 'l' } as const)[from.side] : undefined });
    onSelect(id);
    setEditing({ card: id });
    return id;
  };
  /** a new card of any kind where the board was double-clicked */
  const bgDouble = (e: React.MouseEvent) => {
    if (!isUi(e.target)) newMenu(e);
  };
  const newMenu = (e: React.MouseEvent) => {
    const w = toWorld(e.clientX, e.clientY);
    showMenu(e, types.map((ty) => ({ label: t('新建「{k}」卡片', { k: ty.name }), onClick: () => (primeKeyboard(), newCardAt(ty.id, snap(w.x - cardW(ty.id) / 2), snap(w.y - 20))) })));
  };
  // ---- export a picked area as a sharp PNG on white ----
  const exportRegion = async (region: { x: number; y: number; w: number; h: number }) => {
    const scale = safeScale(region.w, region.h, 3);
    await document.fonts?.ready; // the canvas draws text only in fonts that are loaded
    // load the pictures of picture cards first (drawing is synchronous)
    const images = new Map<string, HTMLImageElement>();
    for (const b of boxes.values()) {
      const im = isImg(b.card) && b.card.image ? await db.cardImages.get(b.card.image.id) : undefined;
      if (!im) continue;
      const el = new Image();
      el.src = im.data;
      await el.decode().catch(() => {});
      images.set(im.id, el);
    }
    const cv = drawBoardImage(
      {
        region,
        boxes: [...boxes.values()],
        routes,
        frames: frames.map((f) => ({ x: f.x, y: f.y, w: f.w ?? 200, h: f.h ?? 120, text: f.text, color: f.color ? FRAME_COLORS[f.color] : undefined, highlight: f.highlight })),
        color: cardColor,
        kindName: (k) => kindLabel(k),
        paperTitle: (c) => (c.paperId ? paperMap.get(c.paperId)?.title ?? t('（文献已删除）') : undefined),
        marker: (m) => markers[m] ?? markers.darkBig,
        geo: { HEAD, ROW, BULLET, INFO, NOTE_LINE, CITE_H, LINE },
        images,
      },
      scale,
    );
    const blob = await new Promise<Blob | null>((res) => cv.toBlob(res, 'image/png'));
    if (!blob) return;
    const name = ((await db.questionNets.get(netId))?.name || t('卡片网络')).replace(/[\/:*?"<>|]/g, '_');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name + '.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };
  /** everything on the board, with a margin */
  const wholeBoard = () => {
    const all = [...boxes.values(), ...frames.map((f) => ({ x: f.x, y: f.y, w: f.w ?? 200, h: f.h ?? 120 }))];
    if (!all.length) return null;
    const pad = 40;
    const x1 = Math.min(...all.map((b) => b.x)) - pad, y1 = Math.min(...all.map((b) => b.y)) - pad;
    const x2 = Math.max(...all.map((b) => b.x + b.w)) + pad, y2 = Math.max(...all.map((b) => b.y + b.h)) + pad;
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  };
  const exportDown = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const a = toWorld(e.clientX, e.clientY);
    let last = a;
    setMarquee({ a, b: a });
    track(
      e,
      (ev) => ((last = toWorld(ev.clientX, ev.clientY)), setMarquee({ a, b: last })),
      async (_ev, moved) => {
        setMarquee(null);
        const w = Math.abs(last.x - a.x), h = Math.abs(last.y - a.y);
        if (!moved || w < 10 || h < 10) return; // a click: keep waiting for a drag
        setExportSel(false);
        await exportRegion({ x: Math.min(a.x, last.x), y: Math.min(a.y, last.y), w, h });
      },
    );
  };

  /** add a card to the selection, or take it out */
  const toggleMulti = (id: string) => {
    const next = new Set(multi.size ? multi : selected && boxes.has(selected) ? [selected] : []);
    next.has(id) ? next.delete(id) : next.add(id);
    setMulti(next.size > 1 ? next : new Set());
    onSelect(next.has(id) ? id : next.size ? [...next].pop()! : null);
  };
  const removeGroup = (group: Box[]) => {
    void (async () => {
      await remember('boardCards', group.map((g) => g.ref));
      for (const g of group) g.card.kind === 'note' ? await dropNote(g.id) : await removeFromBoard(netId, g.id);
    })();
    setMulti(new Set()), onSelect(null);
  };
  /** joins two cards (or a frame); a new line can be undone */
  const join = async (from: string, to: string, opts: Parameters<typeof linkCards>[2]) => {
    const before = new Set(links.map((l) => l.id));
    const id = await linkCards(from, to, opts);
    if (id && !before.has(id)) undoStack.current.push(() => deleteLink(id));
  };
  /** 连线: the card or frame tapped after it becomes the other end */
  const linkTo = async (to: string) => {
    const from = linkFrom;
    setLinkFrom(null);
    const A = from ? anyBox(from) : undefined, B = anyBox(to);
    if (!from || from === to || !A || !B) return;
    await join(from, to, { fromSide: nearestSide(A, { x: B.x + B.w / 2, y: B.y + B.h / 2 }), toSide: nearestSide(B, { x: A.x + A.w / 2, y: A.y + A.h / 2 }) });
  };
  const startEdit = async (c: Card, onText = true) => {
    if (isText(c) && onText) return setEditing({ card: c.id, text: true });
    if (!c.noTitle || c.kind === 'topic' || isImg(c)) return setEditing({ card: c.id });
    if (!c.rows.length) primeKeyboard();
    setEditing({ card: c.id, row: c.rows[0]?.id ?? (await addRow(c.id)) });
  };
  /** the card (and entry) at world point w that can take a source card in */
  const takerAt = (w: Pt, src: string) => {
    const hit = [...boxes.values()].reverse().find((x) => x.id !== src && x.card.kind !== 'source' && w.x >= x.x && w.x <= x.x + x.w && w.y >= x.y && w.y <= x.y + x.h);
    if (!hit) return null;
    const row = hit.card.rows.find((r) => { const y = rowY(hit, r.id); return y !== null && w.y >= y - ROW / 2 && w.y < y - ROW / 2 + rowH(hit, r.id); });
    return { card: hit.id, row: row?.id };
  };
  const takeCardIn = async (src: string, to: { card: string; row?: string }) => {
    undoStack.current.push(await takeIn(netId, src, to.card, to.row));
    setMulti(new Set()), onSelect(to.card);
    setStatus(t('引文已放进卡片（Ctrl+Z 撤销）')), setTimeout(() => setStatus(''), 2500);
  };
  const cardDown = (e: React.PointerEvent, b: Box) => {
    if (viewOnly) return;
    if (e.button !== 0 || (e.target as HTMLElement).closest('textarea, input, button, .gb-handle, .gb-size')) return;
    e.stopPropagation();
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-row]')?.dataset.row;
    const held = (x: number, y: number) => (row ? (onSelect(b.id), rowMenu(pressAt(x, y), b.card, row)) : cardMenu(pressAt(x, y), b));
    // a finger moves only a card that is already picked: the first tap picks it
    if (isTouch(e) && (linkFrom || (selected !== b.id && !multi.has(b.id))))
      return touchPan(e, () => {
        if (linkFrom) return void linkTo(b.id);
        setSelLink(null), setSelFrame(null);
        if (pickMode) return toggleMulti(b.id);
        setMulti(new Set()), onSelect(b.id);
      }, held);
    wrapRef.current?.focus({ preventScroll: true });
    setSelLink(null), setSelFrame(null);
    if (e.shiftKey || e.ctrlKey || e.metaKey) return toggleMulti(b.id);
    const group = multi.size > 1 && multi.has(b.id) ? [...multi].map((id) => boxes.get(id)).filter((x): x is Box => !!x) : null;
    if (!group && multi.size) setMulti(new Set());
    if (selected !== b.id) onSelect(b.id);
    const k = viewRef.current.k;
    let last = { x: b.x, y: b.y };
    let taker: { card: string; row?: string } | null = null;
    track(
      e,
      (ev) => {
        if (!group && b.card.kind === 'source') setTakeTo((taker = takerAt(toWorld(ev.clientX, ev.clientY), b.id)));
        last = { x: snap(b.x + (ev.clientX - e.clientX) / k), y: snap(b.y + (ev.clientY - e.clientY) / k) };
        if (group) setGroupDrag({ ids: new Set(group.map((g) => g.id)), dx: last.x - b.x, dy: last.y - b.y });
        else setDragPos({ id: b.id, ...last });
      },
      async (_ev, moved) => {
        setTakeTo(null);
        if (moved && taker) return void (await takeCardIn(b.id, taker), setDragPos(null));
        if (group) {
          const dx = last.x - b.x, dy = last.y - b.y;
          if (moved && (dx || dy)) (await remember('boardCards', group.map((g) => g.ref)), await savePositions(netId, group.map((g) => ({ ref: 'c:' + g.id, x: g.x + dx, y: g.y + dy }))));
          else if (!moved && isTouch(e) && pickMode) toggleMulti(b.id);
          else if (!moved) setMulti(new Set()); // a plain click picks just this card
          setGroupDrag(null);
          return;
        }
        if (moved) (await remember('boardCards', [b.ref]), await savePositions(netId, [{ ref: 'c:' + b.id, ...last }]));
        setDragPos(null);
      },
      held,
    );
  };

  const handleDown = (e: React.PointerEvent, from: string, fromRow?: string, fromSide?: Side) => {
    if (viewOnly) return;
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
        const toRow = el?.closest<HTMLElement>('[data-row]')?.dataset.row;
        const to = el?.closest<HTMLElement>('[data-card]')?.dataset.card ?? (el?.closest('.gb-tools, .gb-zoom') ? undefined : frameAt(toWorld(ev.clientX, ev.clientY)));
        if (to && to !== from) {
          const tb = anyBox(to);
          const toSide = !toRow && fromSide && tb ? nearestSide(tb, toWorld(ev.clientX, ev.clientY)) : undefined;
          await join(from, to, { fromRow, toRow, fromSide, toSide });
        } else if (!to) {
          const w = toWorld(ev.clientX, ev.clientY);
          const kind = defaultKind();
          await newCardAt(kind, w.x, w.y - 20, { id: from, row: fromRow, side: fromSide });
        }
      },
    );
  };

  // ---- drag either end of a selected line onto another card (or one of its entries) to re-point it ----
  const [endDrag, setEndDrag] = useState<string | null>(null);
  const endDown = (e: React.PointerEvent, l: CardLink, end: 'from' | 'to', fixed: Pt) => {
    if (viewOnly) return;
    e.stopPropagation();
    e.preventDefault();
    if (e.button !== 0) return;
    setEndDrag(l.id);
    setConnect({ from: '', a: fixed, b: toWorld(e.clientX, e.clientY) });
    track(
      e,
      (ev) => setConnect({ from: '', a: fixed, b: toWorld(ev.clientX, ev.clientY) }),
      async (ev, moved) => {
        setConnect(null);
        setEndDrag(null);
        if (!moved) return;
        const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
        const id = el?.closest<HTMLElement>('[data-card]')?.dataset.card ?? (el?.closest('.gb-tools, .gb-zoom') ? undefined : frameAt(toWorld(ev.clientX, ev.clientY)));
        const row = el?.closest<HTMLElement>('[data-row]')?.dataset.row;
        const other = end === 'from' ? l.to : l.from;
        if (!id || id === other) return; // dropped on empty space or on the other end: no change
        const cur = end === 'from' ? [l.from, l.fromRow] : [l.to, l.toRow];
        if (cur[0] === id && cur[1] === row) return;
        const bends = { ...(l.bends ?? {}) };
        delete bends[netId]; // the old bend no longer fits the new route
        const tb = anyBox(id);
        const side = !row && tb ? nearestSide(tb, toWorld(ev.clientX, ev.clientY)) : undefined;
        await setLink(l.id, end === 'from' ? { from: id, fromRow: row, fromSide: side, bends } : { to: id, toRow: row, toSide: side, bends });
        onSelect(null);
      },
    );
  };

  // ---- drop cards from the dataset table ----
  const onDragOver = (e: React.DragEvent) => {
    if (viewOnly) return;
    if (e.dataTransfer.types.includes(DT_CARD) || e.dataTransfer.types.includes('Files')) (e.preventDefault(), setDropHint(true));
  };
  /** a picture dropped or pasted: onto a card it becomes that card's picture, elsewhere a new card holds it */
  const putImage = async (file: Blob, onCard: string | null, at: Pt) => {
    let id = onCard;
    if (!id) {
      id = await createCard(defaultKind(), '');
      await updateCard(id, { noTitle: true });
      await placeCard(netId, id, snap(at.x - cardW(defaultKind()) / 2), snap(at.y - 20));
    }
    await setCardImage(id, file);
    onSelect(id);
  };
  const onDrop = async (e: React.DragEvent) => {
    setDropHint(false);
    if (viewOnly) return void e.preventDefault();
    const file = firstImage(e.dataTransfer.files);
    if (file) {
      e.preventDefault();
      const onCard = (e.target as HTMLElement).closest('[data-card]')?.getAttribute('data-card') ?? null;
      return void putImage(file, onCard, toWorld(e.clientX, e.clientY));
    }
    const id = e.dataTransfer.getData(DT_CARD);
    if (!id || !cards.has(id)) return;
    e.preventDefault();
    const w = toWorld(e.clientX, e.clientY);
    const taker = cards.get(id)!.kind === 'source' ? takerAt(w, id) : null;
    if (taker) return void takeCardIn(id, taker);
    await placeCard(netId, id, w.x - 40, w.y - 20);
    onSelect(id);
  };

  // ---- menus ----
  const toggleFold = async (b: Box) => {
    const rec = placed?.find((x) => x.id === b.ref);
    if (viewOnly) return setViewFold((m) => new Map(m).set(b.ref, !(m.get(b.ref) ?? !!rec?.collapsed)));
    await remember('boardCards', [b.ref]);
    await db.boardCards.update(b.ref, { collapsed: rec?.collapsed ? undefined : true });
  };
  const cardMenu = (e: React.MouseEvent, b: Box) => {
    e.preventDefault();
    e.stopPropagation();
    onSelect(b.id);
    const c = b.card;
    const items: MenuItem[] = [
      { label: t('编辑标题'), onClick: () => setEditing({ card: c.id }) },
      ...(c.kind !== 'topic' ? [{ label: t('添加条目'), onClick: async () => setEditing({ card: c.id, row: await addRow(c.id) }) }] : []),
      ...(branch.folded.has(c.id) || branch.under(c.id).size ? [{ label: branch.folded.has(c.id) ? t('展开分支') : t('收起分支（{n} 张）', { n: branch.under(c.id).size }), onClick: () => toggleFold(b) }] : []),
      ...(c.kind !== 'topic'
        ? [
            {
              label: t('显示为'),
              submenu: [
                { label: (!c.asText && !c.asImage ? '✓ ' : '　 ') + t('条目'), onClick: () => updateCard(c.id, { asText: undefined, asImage: undefined }) },
                { label: (isText(c) ? '✓ ' : '　 ') + t('文本笔记'), onClick: () => updateCard(c.id, { asText: true, asImage: undefined }) },
                { label: (isImg(c) ? '✓ ' : '　 ') + t('图片'), onClick: () => updateCard(c.id, { asImage: true, asText: undefined }) },
              ],
            },
            ...(isImg(c)
              ? [{
                  label: c.image ? t('换一张图片…') : t('选择图片…'),
                  onClick: () => {
                    const inp = document.createElement('input');
                    inp.type = 'file';
                    inp.accept = 'image/*';
                    inp.onchange = () => { const f = firstImage(inp.files); if (f) setCardImage(c.id, f); };
                    inp.click();
                  },
                }]
              : []),
          ]
        : []),
      ...(c.kind === 'topic'
        ? [{
            label: t('颜色'),
            submenu: [[undefined, '默认颜色'] as const, ...Object.entries(TOPIC_COLORS).map(([k, [, n]]) => [k, n] as const)].map(([k, n]) => ({
              label: (c.color === k ? '✓ ' : '　 ') + t(n),
              swatch: k ? TOPIC_COLORS[k][0] : typeOf('topic').color,
              // several cards selected together: all their topics take the colour
              onClick: () => [...(multi.has(c.id) ? multi : [c.id])].forEach((id) => cards.get(id)?.kind === 'topic' && void updateCard(id, { color: k })),
            })),
          }]
        : []),
      ...(c.kind === 'topic' ? [{ label: c.titleOnly ? t('显示列表和笔记') : t('只显示标题（上下居中）'), onClick: () => updateCard(c.id, { titleOnly: c.titleOnly ? undefined : true }) }] : []),
      ...(isTitleOnly(c) ? [] : [{ label: c.noTitle ? t('显示标题') : t('不显示标题'), onClick: () => updateCard(c.id, { noTitle: c.noTitle ? undefined : true }) }]),
      ...(b.w !== cardW(c.kind) || placed?.find((x) => x.id === b.ref)?.h ? [{ label: t('恢复默认大小'), onClick: async () => (await remember('boardCards', [b.ref]), db.boardCards.update(b.ref, { w: undefined, h: undefined })) }] : []),
      { label: t('类型'), submenu: types.map((ty) => ({ label: (c.kind === ty.id ? '✓ ' : '　') + ty.name, onClick: () => updateCard(c.id, { kind: ty.id }) })) },
      ...(c.paperId && paperMap.get(c.paperId)?.hasFile ? [{ label: t('阅读 PDF'), onClick: () => onOpenPdf(c.paperId!) }] : []),
      { divider: true, label: '' },
      c.kind === 'note' ? { label: t('删除注释卡片'), danger: true, onClick: () => dropNote(c.id) } : { label: t('从这个网络移除（卡片保留在数据集）'), onClick: () => (unplace(c.id), onSelect(null)) },
    ];
    showMenu(e, items);
  };
  const rowMenu = (e: React.MouseEvent, c: Card, rowId: string) => {
    e.preventDefault();
    e.stopPropagation();
    const r = c.rows.find((x) => x.id === rowId);
    const src = c.kind === 'source' ? c : allLinks.filter((l) => l.to === c.id && l.toRow === rowId).map((l) => cards.get(l.from)).find((x) => x?.paperId);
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
      { label: t('线型'), submenu: ([[undefined, '自动（按卡片种类）'], ['solid', '实线'], ['dashed', '虚线']] as const).map(([v, n]) => ({ label: (l.dash === v ? '✓ ' : '　') + t(n), onClick: () => setLink(l.id, { dash: v }) })) },
      { label: t('箭头方向'), submenu: ARROWS.map(([v, s, n]) => ({ label: ((l.arrow ?? 'fwd') === v ? '✓ ' : '　') + s + '  ' + t(n), onClick: () => setLink(l.id, { arrow: v === 'fwd' ? undefined : v }) })) },
      { label: l.tone === 'refutes' ? t('取消「反驳 / 质疑」') : t('标为反驳 / 质疑（红线）'), onClick: () => setLink(l.id, l.tone === 'refutes' ? { tone: undefined } : { tone: 'refutes' }) },
      { divider: true, label: '' },
      { label: t('删除连线'), danger: true, onClick: () => dropLink(l.id) },
    ]);
  };
  const editLabel = async (l: CardLink) => {
    const v = await askText(t('连线文字'), l.label, t('例如：导致、对比、例子'));
    if (v !== null) setLink(l.id, { label: v });
  };

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('textarea, input, .rich')) return;
    const mod = e.ctrlKey || e.metaKey;
    if (viewOnly && mod) return;
    if (mod && e.key.toLowerCase() === 'z') return void (e.preventDefault(), undo());
    if (mod) return;
    if (e.key === '+' || e.key === '=') return void zoomCenter(1.2);
    if (e.key === '-' || e.key === '_') return void zoomCenter(1 / 1.2);
    if (e.key === '0') return void zoomAt(1, (wrapRef.current?.clientWidth ?? 0) / 2, (wrapRef.current?.clientHeight ?? 0) / 2);
    if (e.key === 'f' || e.key === 'F') return void fit();
    if (viewOnly && e.key !== 'Escape') return;
    const group = [...multi].map((id) => boxes.get(id)).filter((x): x is Box => !!x);
    if (e.key.startsWith('Arrow') && group.length > 1) {
      e.preventDefault();
      const st = GRID * (e.shiftKey ? 5 : 1);
      const dx = e.key === 'ArrowLeft' ? -st : e.key === 'ArrowRight' ? st : 0, dy = e.key === 'ArrowUp' ? -st : e.key === 'ArrowDown' ? st : 0;
      void remember('boardCards', group.map((g) => g.ref)).then(() => savePositions(netId, group.map((g) => ({ ref: 'c:' + g.id, x: g.x + dx, y: g.y + dy }))));
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && group.length > 1) {
      removeGroup(group);
      return;
    }
    if (e.key.startsWith('Arrow') && selected && boxes.has(selected)) {
      e.preventDefault();
      const b = boxes.get(selected)!;
      const st = GRID * (e.shiftKey ? 5 : 1);
      const dx = e.key === 'ArrowLeft' ? -st : e.key === 'ArrowRight' ? st : 0, dy = e.key === 'ArrowUp' ? -st : e.key === 'ArrowDown' ? st : 0;
      void remember('boardCards', [b.ref]).then(() => savePositions(netId, [{ ref: 'c:' + b.id, x: b.x + dx, y: b.y + dy }]));
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (selFrame) dropFrame(selFrame);
      else if (selLink) (dropLink(selLink), setSelLink(null));
      else if (selected && boxes.has(selected)) boxes.get(selected)!.card.kind === 'note' ? dropNote(selected) : (unplace(selected), onSelect(null));
    } else if (e.key === 'Escape') (setMulti(new Set()), setPickMode(false), onSelect(null), setSelLink(null), setSelFrame(null), setPlacing(null), setGhost(null), setExportSel(false), setLinkFrom(null));
    else if (e.key === 'Enter' && selected && boxes.has(selected)) (e.preventDefault(), setEditing({ card: selected }));
  };

  // ---- connections, routed at right angles ----
  const routes = useMemo(() => {
    const bentX = (l: CardLink, lo: number, hi: number) => {
      const v = bendDrag?.id === l.id ? bendDrag.v : l.bends?.[netId];
      return v !== undefined && v >= lo && v <= hi ? v : undefined;
    };
    const out: { l: CardLink; pts: Pt[]; st: ReturnType<typeof styleOf>; mid: Pt; vertical: boolean }[] = [];
    for (const l of links) {
      const A = anyBox(l.from),
        B = anyBox(l.to);
      if (!A || !B) continue;
      const base = styleOf(l, A.card, B.card);
      const tinted = l.color === 'black' ? { ...base, c: '#33363b', m: 'darkBig' } : l.color === 'gray' ? { ...base, c: '#a7a29a', m: 'grayBig' } : base;
      const st = l.dash === 'solid' ? { ...tinted, dash: undefined } : l.dash === 'dashed' ? { ...tinted, dash: tinted.dash ?? '7 5' } : tinted;
      if (l.fromSide || l.toSide) {
        const pt = (X: Box, side: Side, row?: string): Pt => {
          const ry = rowY(X, row);
          if (side === 't') return { x: X.x + X.w / 2, y: X.y };
          if (side === 'b') return { x: X.x + X.w / 2, y: X.y + X.h };
          return { x: side === 'l' ? X.x : X.x + X.w, y: ry ?? X.y + X.h / 2 };
        };
        const toward = (X: Box, Y: Box): Side => (Y.x + Y.w / 2 >= X.x + X.w / 2 ? 'r' : 'l'); // rows attach on the left or right
        const sa: Side = l.fromRow ? toward(A, B) : l.fromSide ?? nearestSide(A, { x: B.x + B.w / 2, y: B.y + B.h / 2 });
        const sb: Side = l.toRow ? toward(B, A) : l.toSide ?? nearestSide(B, { x: A.x + A.w / 2, y: A.y + A.h / 2 });
        let pa = pt(A, sa, l.fromRow);
        if (!l.fromRow && horiz(sa) && A.bullets.some((x) => x.id === l.id)) {
          const i = A.bullets.findIndex((x) => x.id === l.id);
          pa = { x: pa.x, y: bulletY(A, i) };
        }
        let pb = pt(B, sb, l.toRow);
        if (!l.toRow && horiz(sb) && B.bullets.some((x) => x.id === l.id)) {
          const i = B.bullets.findIndex((x) => x.id === l.id);
          pb = { x: pb.x, y: bulletY(B, i) };
        }
        // from a listed topic straight across when the other card is level with that entry
        if (!l.fromRow && A.bullets.some((x) => x.id === l.id) && horiz(sa) && !l.toRow && horiz(sb) && !B.bullets.some((x) => x.id === l.id) && pa.y >= B.y + 12 && pa.y <= B.y + B.h - 12) pb = { x: pb.x, y: pa.y };
        const pts = sideRoute(pa, sa, pb, sb, A, B, bendDrag?.id === l.id ? bendDrag.v : l.bends?.[netId]);
        // the middle segment is the one a bend drag moves and where the label sits
        const k = pts.length === 3 ? 0 : pts.length === 4 ? 1 : 2;
        const p1 = pts[k], p2 = pts[k + 1];
        // middle segment runs sideways: dragging moves it up/down (a zero-length one turns the other way from the segment before it)
        const vertical = p1.x !== p2.x ? true : p1.y !== p2.y ? false : k > 0 && pts[k - 1].x === p1.x;
        out.push({ l, pts, st, mid: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 }, vertical });
        continue;
      }
      const ai = A.bullets.findIndex((x) => x.id === l.id);
      const ay = rowY(A, l.fromRow) ?? (ai >= 0 ? bulletY(A, ai) : A.y + A.h / 2);
      let by: number;
      if (B.bullets.some((x) => x.id === l.id) && !l.toRow) {
        const i = B.bullets.findIndex((x) => x.id === l.id);
        by = bulletY(B, i);
      } else if (B.bullets.length && B.head === HEAD) by = B.y + HEAD / 2; // not one of the listed: level with the title, so it does not seem to point at an entry
      else by = rowY(B, l.toRow) ?? B.y + Math.min(B.h / 2, B.head + 20);
      let pts: Pt[];
      const below = B.y > A.y + A.h && B.x < A.x + A.w && B.x + B.w > A.x;
      const above = A.y > B.y + B.h && B.x < A.x + A.w && B.x + B.w > A.x;
      if ((below || above) && !l.fromRow && !l.toRow) {
        const x1 = A.x + A.w / 2,
          x2 = B.x + B.w / 2;
        const y1 = below ? A.y + A.h : A.y,
          y2 = below ? B.y : B.y + B.h;
        const bent = bendDrag?.id === l.id ? bendDrag.v : l.bends?.[netId];
        const lo = Math.min(y1, y2) + 10, hi = Math.max(y1, y2) - 10;
        const my = bent !== undefined && bent >= lo && bent <= hi ? bent : Math.abs(y2 - y1) < 40 ? (y1 + y2) / 2 : snap((y1 + y2) / 2);
        pts = [{ x: x1, y: y1 }, { x: x1, y: my }, { x: x2, y: my }, { x: x2, y: y2 }];
      } else if (B.x > A.x + A.w) {
        const x1 = A.x + A.w,
          x2 = B.x;
        const slots = Math.max(1, Math.floor((x2 - x1 - 40) / 10));
        const cx = bentX(l, x1 + 10, x2 - 10) ?? (x2 - x1 < 40 ? (x1 + x2) / 2 : x1 + 20 + (hash(l.id) % slots) * 10);
        pts = [{ x: x1, y: ay }, { x: cx, y: ay }, { x: cx, y: by }, { x: x2, y: by }];
      } else if (A.x > B.x + B.w) {
        const x1 = A.x,
          x2 = B.x + B.w;
        const slots = Math.max(1, Math.floor((x1 - x2 - 40) / 10));
        const cx = bentX(l, x2 + 10, x1 - 10) ?? (x1 - x2 < 40 ? (x1 + x2) / 2 : x2 + 20 + (hash(l.id) % slots) * 10);
        pts = [{ x: x1, y: ay }, { x: cx, y: ay }, { x: cx, y: by }, { x: x2, y: by }];
      } else {
        const right = Math.max(A.x + A.w, B.x + B.w);
        const cx = bentX(l, right + 10, Infinity) ?? right + 30 + (hash(l.id) % 4) * 10;
        pts = [{ x: A.x + A.w, y: ay }, { x: cx, y: ay }, { x: cx, y: by }, { x: B.x + B.w, y: by }];
      }
      const vertical = pts[1].y === pts[2].y && pts[0].x === pts[1].x; // middle segment runs sideways
      const mid = vertical ? { x: (pts[1].x + pts[2].x) / 2, y: pts[1].y } : { x: pts[1].x, y: (pts[1].y + pts[2].y) / 2 };
      out.push({ l, pts, st, mid, vertical });
    }
    return out;
  }, [links, boxes, frameBoxes, bendDrag, netId]); // eslint-disable-line react-hooks/exhaustive-deps

  const f = filter.trim().toLowerCase();
  const matches = (c: Card) => !f || (c.title + ' ' + plainText(c.note) + ' ' + c.rows.map((r) => r.text).join(' ')).toLowerCase().includes(f);
  const near = new Set<string>();
  if (selected) for (const r of routes) if (r.l.from === selected || r.l.to === selected) (near.add(r.l.from), near.add(r.l.to));
  const fedRows = new Set(links.filter((l) => l.toRow && cards.get(l.from)?.kind === 'source').map((l) => l.to + '|' + l.toRow));

  // ---- render ----
  const renderCard = (b: Box) => {
    const c = b.card;
    const p = c.paperId ? paperMap.get(c.paperId) : undefined;
    const sel = selected === c.id || multi.has(c.id);
    const editTitle = editing?.card === c.id && !editing.row && !editing.text;
    const txt = isText(c);
    const editText = txt && editing?.card === c.id && !!editing.text;
    return (
      <div
        key={c.id}
        data-card={c.id}
        className={'gb-card gb-' + c.kind + ' k-' + c.kind + (sel ? ' sel' : '') + (near.has(c.id) && !sel ? ' near' : '') + (dragPos?.id === c.id || groupDrag?.ids.has(c.id) ? ' dragging' + (takeTo ? ' entering' : '') : '') + (takeTo?.card === c.id ? (takeTo.row ? ' taking-row' : ' taking') : '') + (matches(c) ? '' : ' faded') + (b.clip ? ' clip' : '') + (c.noTitle && !isTitleOnly(c) ? ' notitle' : '') + (isTitleOnly(c) ? ' titleonly' : '')}
        style={{ left: b.x, top: b.y, width: b.w, height: b.h, ['--tc' as string]: cardColor(c) }}
        onPointerDown={(e) => cardDown(e, b)}
        onDoubleClick={(e) => (e.stopPropagation(), void startEdit(c, !(e.target as HTMLElement).closest('.gb-head')))}
        onContextMenu={(e) => cardMenu(e, b)}
      >
        {(() => {
          const folded = branch.folded.has(c.id);
          const n = folded || sel ? branch.under(c.id).size : 0;
          return n > 0 ? (
            <button className={'gb-fold' + (folded ? ' on' : '')} title={folded ? t('展开分支') : t('收起分支（{n} 张）', { n })} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onClick={(e) => (e.stopPropagation(), toggleFold(b))}>
              {folded ? '+' + n : '−'}
            </button>
          ) : null;
        })()}
        {(!c.noTitle || isTitleOnly(c)) && <div className="gb-head" title={c.title}>
          {editTitle ? (
            <InlineEdit
              value={c.title}
              placeholder={t('标题')}
              onDone={async (v, next) => {
                setEditing(null);
                if (v === null) return;
                if (v.trim() !== c.title) await updateCard(c.id, { title: v.trim() });
                // Enter after the title goes straight on to the card's content: its first entry (a new one when empty) or its note
                if (next && txt) setEditing({ card: c.id, text: true });
                else if (next && c.kind !== 'topic' && !isImg(c)) setEditing({ card: c.id, row: c.rows[0]?.id ?? (await addRow(c.id)) });
              }}
            />
          ) : (
            <span>{c.title || <i className="gb-ph">{kindLabel(c.kind)}</i>}</span>
          )}
          {safeUrl(c.url) && !editTitle && isTitleOnly(c) && (
            <a className="gb-url" href={safeUrl(c.url)} target="_blank" rel="noreferrer" title={c.url} onPointerDown={hold} onDoubleClick={(e) => e.stopPropagation()}>
              <Icon name="external" size={12} />
            </a>
          )}
        </div>}
        {c.kind === 'source' && c.paperId && (
          <div className="gb-info" title={p?.title}>
            {p ? p.title : t('（文献已删除）')}
          </div>
        )}
        {editText ? (
          <RichEdit floating autoFocus className="gb-textedit" value={c.note} placeholder={t('写笔记…（Ctrl+Enter 或点外面保存，Esc 取消）')} onDone={(v) => (setEditing(null), v !== null && updateCard(c.id, { note: v }))} />
        ) : (c.kind === 'topic' || txt) && b.noteLines ? (
          <div className={'gb-topicnote' + (txt ? ' gb-textnote' : '')} style={{ height: b.noteLines * NOTE_LINE + 12, WebkitLineClamp: b.noteLines }} title={plainText(c.note)}>
            {plainText(c.note).trim() ? <RichText text={c.note.trim()} /> : <i className="gb-ph">{t('双击写笔记')}</i>}
          </div>
        ) : null}
        {b.cites && <CiteTags layout={b.cites} className="whole" onOpen={(at) => setCitePop({ card: c.id, row: '', at })} />}
        {b.bullets.length > 0 && (
          <ul className="gb-bullets">
            {b.bullets.map((l, i) => (
              <li key={l.id} style={b.bulletLines[i].length > 1 ? { height: BULLET + (b.bulletLines[i].length - 1) * LINE } : undefined} className={b.bulletLines[i].length > 1 ? 'tall' : ''} onPointerDown={hold} onClick={() => onSelect(l.from === c.id ? l.to : l.from)} title={cards.get(l.from === c.id ? l.to : l.from)?.title}>
                <Lines lines={b.bulletLines[i]} />
              </li>
            ))}
          </ul>
        )}
        {isImg(c) && <BoardImage card={c} height={b.imgH ?? 72} onOpen={setLightbox} />}
        {(c.kind === 'topic' || txt || isImg(c) ? [] : c.rows).map((r) =>
          editing?.card === c.id && editing.row === r.id ? (
            <div key={r.id} className={'gb-row editing' + (tall(b, r.id) ? ' tall' : '')} style={{ height: rowH(b, r.id) - 2 - (b.rowCites?.has(r.id) && !b.rowCites.get(r.id)!.inline ? CITE_H : 0), marginBottom: b.rowCites?.has(r.id) && !b.rowCites.get(r.id)!.inline ? CITE_H + 2 : undefined }}>
              <InlineEdit
                wrap
                onText={(text) => setRowDraft({ row: r.id, text })}
                value={r.text}
                placeholder={t('输入条目，Enter 下一条')}
                onDone={async (v, next) => {
                  setEditing(null);
                  if (v === null || !v.trim() || v === r.text) setRowDraft(null);
                  if (v === null) return void (!r.text && deleteRow(c.id, r.id));
                  if (!v.trim()) return void deleteRow(c.id, r.id);
                  if (v !== r.text) {
                    await updateRow(c.id, r.id, v.trim());
                    setRowDraft((d) => (d?.row === r.id ? null : d));
                  }
                  if (next) setEditing({ card: c.id, row: await addRow(c.id, '', undefined, r.id) });
                }}
              />
            </div>
          ) : (
            <div
              key={r.id}
              data-row={r.id}
              className={'gb-row' + (fedRows.has(c.id + '|' + r.id) ? ' fed' : '') + (b.rowCites?.has(r.id) ? (b.rowCites.get(r.id)!.inline ? ' cited' : ' cited two') : '') + (tall(b, r.id) ? ' tall' : '') + (takeTo?.card === c.id && takeTo.row === r.id ? ' take' : '')}
              style={tall(b, r.id)}
              title={r.text + (r.page ? `  (p.${r.page})` : '')}
              onDoubleClick={(e) => (e.stopPropagation(), setEditing({ card: c.id, row: r.id }))}
              onContextMenu={(e) => rowMenu(e, c, r.id)}
            >
              <span><Lines lines={b.rowLines?.get(r.id) ?? [r.text]} /></span>
              {b.rowCites?.has(r.id) ? <CiteTags layout={b.rowCites.get(r.id)!} className="ofrow" onOpen={(at) => setCitePop({ card: c.id, row: r.id, at })} /> : r.page ? <em>p.{r.page}</em> : null}
              <span className="gb-handle row" title={t('从这一条拖出连线')} onPointerDown={(e) => handleDown(e, c.id, r.id)} />
            </div>
          ),
        )}
        {!viewOnly && c.kind !== 'topic' && !txt && !isImg(c) && (
          <div
            className="gb-row add"
            onPointerDown={hold}
            onClick={async (e) => (e.stopPropagation(), primeKeyboard(), onSelect(c.id), setEditing({ card: c.id, row: await addRow(c.id) }))}
          >
            ＋
          </div>
        )}
        {cardUrl(c) && !isTitleOnly(c) && (
          // the card's web address, under its entries and note (a source card: its paper's)
          <a className="gb-urlline" href={cardUrl(c)} target="_blank" rel="noreferrer" title={cardUrl(c)} onPointerDown={hold} onDoubleClick={(e) => e.stopPropagation()}>
            <Icon name="external" size={11} />
            <span>{shortUrl(cardUrl(c)!)}</span>
          </a>
        )}
        {(['t', 'r', 'b', 'l'] as const).map((side) => (
          <span key={side} className={'gb-handle s-' + side} title={t('拖到另一张卡片或其中一条上连线；拖到空白处新建卡片')} onPointerDown={(e) => handleDown(e, c.id, undefined, side)} />
        ))}
        <span className="gb-size-r" title={t('按住 Ctrl 拖动调整宽度')} onPointerDown={(e) => sizeDown(e, b, b.ref, 'x')} />
        <span className="gb-size-b" title={t('按住 Ctrl 拖动调整高度')} onPointerDown={(e) => sizeDown(e, b, b.ref, 'y')} />
        <span className="gb-size" title={t('拖动调整大小')} onPointerDown={(e) => sizeDown(e, b)} />
      </div>
    );
  };

  const markers: Record<string, [string, number]> = { green: [typeOf('source').color, 7], red: ['#a9473f', 7], redBig: ['#a9473f', 10], gray: ['#a7a29a', 7], grayBig: ['#a7a29a', 10], darkBig: ['#33363b', 10] };
  const g = GRID * view.k;
  // touch: the picked card's toolbar, and large handles for the card being resized or the picked frame
  const one = !viewOnly && touch && selected && multi.size < 2 ? boxes.get(selected) : undefined;
  const bar = one && !editing && !connect && !linkFrom && !placing && !pickMode && !dragPos && !sizeDrag ? one : undefined;
  const frame = selFrame ? frameBoxes.get(selFrame) : undefined;
  const grips = one && resizing === one.id ? one : frame;
  return (
    <div
      ref={wrapRef}
      data-tour="board"
      className={'gb' + (connect || boxMode ? ' connecting' : '') + (placing ? ' placing' : '') + (dropHint ? ' drop' : '') + (sizeKey && !viewOnly ? ' sizing' : '') + (viewOnly ? ' viewonly' : touch ? ' touch' : '')}
      onPointerMove={placing ? (e) => setGhost(isUi(e.target) ? null : toWorld(e.clientX, e.clientY)) : undefined}
      onPointerLeave={placing ? () => setGhost(null) : undefined}
      tabIndex={0}
      onPointerDown={bgDown}
      onDoubleClickCapture={viewOnly ? (e) => !(e.target as HTMLElement).closest('.gb-img') && e.stopPropagation() : undefined}
      onContextMenuCapture={viewOnly ? (e) => !(e.target as HTMLElement).closest('a') && (e.preventDefault(), e.stopPropagation()) : (e) => touchRef.current && !(e.target as HTMLElement).closest('input, textarea, .rich-edit') && (e.preventDefault(), e.stopPropagation())} // fingers: our own long press opens the menu
      onClickCapture={viewOnly ? (e) => (panned.current || pinched.current) && !(e.target as HTMLElement).closest('.gb-zoom, .gb-export-hint, .gb-lightbox') && (e.preventDefault(), e.stopPropagation()) : undefined}
      onDoubleClick={bgDouble}
      onKeyDown={onKey}
      onDragOver={onDragOver}
      onDragLeave={() => setDropHint(false)}
      onDrop={onDrop}
      onPaste={(e) => {
        const tag = (e.target as HTMLElement).tagName;
        if (viewOnly || tag === 'INPUT' || tag === 'TEXTAREA') return;
        const file = firstImage(e.clipboardData?.files);
        if (!file) return;
        e.preventDefault();
        const r = wrapRef.current!.getBoundingClientRect();
        putImage(file, selected && cards.has(selected) && isImg(cards.get(selected)!) ? selected : null, toWorld(r.left + r.width / 2, r.top + r.height / 2));
      }}
      style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${g}px ${g}px` }}
    >
      {lightbox &&
        createPortal(
          <div className="gb-lightbox" onPointerDown={() => setLightbox(null)} onKeyDown={(e) => e.key === 'Escape' && setLightbox(null)} tabIndex={-1} ref={(el) => el?.focus()}>
            <img src={lightbox} alt="" />
          </div>,
          document.body,
        )}
      <div className="gb-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`, ['--inv' as string]: 1 / view.k }}>
        {frames.map(renderFrame)}
        <svg className="gb-svg">
          <defs>
            {Object.entries(markers).map(([k, [c, s]]) => (
              <marker key={k} id={'gb-' + k} viewBox="0 0 10 10" refX="9" refY="5" markerWidth={s} markerHeight={s} markerUnits="userSpaceOnUse" orient="auto-start-reverse">
                <path d="M0,0 L10,5 L0,10 z" fill={c} />
              </marker>
            ))}
          </defs>
          {routes.map(({ l, pts, st, vertical }) => {
            const hot = selLink === l.id || (selected && (l.from === selected || l.to === selected));
            const d = 'M' + pts.map((p) => `${p.x},${p.y}`).join(' L');
            return (
              <g key={l.id} opacity={endDrag === l.id ? 0.3 : selected && !hot ? 0.35 : 1}>
                <path d={d} fill="none" stroke={st.c} strokeWidth={hot ? st.w + 0.8 : st.w} strokeDasharray={st.dash} markerEnd={l.arrow === 'back' || l.arrow === 'none' ? undefined : `url(#gb-${st.m})`} markerStart={l.arrow === 'back' || l.arrow === 'both' ? `url(#gb-${st.m})` : undefined} />
                <path className="gb-hit" d={d} onPointerDown={(e) => bendDown(e, l, vertical)} onDoubleClick={(e) => (e.stopPropagation(), editLabel(l))} onContextMenu={(e) => linkMenu(e, l)}>
                  <title>{l.label || t('双击添加文字，右键更多')}</title>
                </path>
              </g>
            );
          })}
          {connect && <path d={`M${connect.a.x},${connect.a.y} L${connect.b.x},${connect.a.y} L${connect.b.x},${connect.b.y}`} fill="none" stroke="#6f8ea6" strokeWidth={2} strokeDasharray="5 4" />}
        </svg>
        {routes.map(({ l, mid, vertical }) =>
          l.label ? (
            <div key={'t' + l.id} className={'gb-tag' + (selLink === l.id ? ' sel' : '')} title={t('拖动调整连线位置')} style={{ left: mid.x, top: mid.y }} onPointerDown={(e) => bendDown(e, l, vertical)} onDoubleClick={() => editLabel(l)} onContextMenu={(e) => linkMenu(e, l)}>
              {l.label}
            </div>
          ) : null,
        )}
        {[...boxes.values()].map(renderCard)}
        {routes.map(({ l, mid }) =>
          selLink === l.id ? (
            <div key={'lb' + l.id} className="gb-linkbar" style={{ left: mid.x, top: mid.y + (l.label ? 16 : 10) }} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
              {ARROWS.map(([v, s, n]) => (
                <button key={v} className={(l.arrow ?? 'fwd') === v ? 'on' : ''} title={t(n)} onClick={() => setLink(l.id, { arrow: v === 'fwd' ? undefined : v })}>
                  {s}
                </button>
              ))}
              <i />
              <button className={l.dash ? 'on' : ''} title={t('切换实线 / 虚线（右键菜单可恢复自动）')} onClick={() => setLink(l.id, { dash: routes.find((x) => x.l.id === l.id)?.st.dash ? 'solid' : 'dashed' })}>
                {routes.find((x) => x.l.id === l.id)?.st.dash ? '┄' : '━'}
              </button>
              <i />
              <button className={'gb-lc gray' + (l.color === 'gray' ? ' on' : '')} title={t('灰色')} onClick={() => setLink(l.id, { color: l.color === 'gray' ? undefined : 'gray' })} />
              <button className={'gb-lc black' + (l.color === 'black' ? ' on' : '')} title={t('黑色')} onClick={() => setLink(l.id, { color: l.color === 'black' ? undefined : 'black' })} />
              <i />
              <button title={t('编辑连线文字…')} onClick={() => editLabel(l)}>
                {l.label ? t('改文字') : t('＋文字')}
              </button>
              <button className={l.tone === 'refutes' ? 'on red' : ''} title={t('标为反驳 / 质疑（红线）')} onClick={() => setLink(l.id, l.tone === 'refutes' ? { tone: undefined } : { tone: 'refutes' })}>
                {t('反驳')}
              </button>
              <button title={t('删除连线')} onClick={() => (dropLink(l.id), setSelLink(null))}>
                ✕
              </button>
            </div>
          ) : null,
        )}
        {routes.map(({ l, mid }) => (selLink === l.id && !l.label ? <div key={'b' + l.id} className="gb-bend" style={{ left: mid.x, top: mid.y }} title={t('拖动调整连线位置')} onPointerDown={(e) => bendDown(e, l, routes.find((r) => r.l.id === l.id)!.vertical)} /> : null))}
        {routes.map(({ l, pts }) =>
          selLink === l.id
            ? (['from', 'to'] as const).map((end) => {
                const p = end === 'from' ? pts[0] : pts[pts.length - 1];
                const q = end === 'from' ? pts[pts.length - 1] : pts[0];
                return <div key={'e' + end + l.id} className={'gb-end ' + end} style={{ left: p.x, top: p.y }} title={end === 'from' ? t('拖到另一张卡片，改变连线的起点') : t('拖到另一张卡片，改变连线指向')} onPointerDown={(e) => endDown(e, l, end, q)} />;
              })
            : null,
        )}
        {!viewOnly && touch && grips && (['x', 'y', 'xy'] as const).map((axis) => (
          <span key={axis} className={'gb-tsize ' + axis} title={t('拖动调整大小')} style={{ left: axis === 'y' ? grips.x + grips.w / 2 : grips.x + grips.w, top: axis === 'x' ? grips.y + grips.h / 2 : grips.y + grips.h }} onPointerDown={(e) => sizeDown(e, grips, grips.ref, axis)} />
        ))}
        {placing && ghost && <div className={'gb-ghost k-' + placing} style={{ left: snap(ghost.x - cardW(placing) / 2), top: snap(ghost.y - 20), width: cardW(placing), ['--tc' as string]: typeOf(placing).color }} />}
        {marquee && <div className="gb-marquee" style={{ left: Math.min(marquee.a.x, marquee.b.x), top: Math.min(marquee.a.y, marquee.b.y), width: Math.abs(marquee.a.x - marquee.b.x), height: Math.abs(marquee.a.y - marquee.b.y) }} />}
      </div>

      {!viewOnly && <div className="gb-tools" data-tour="board-tools" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
        {types.map((ty) => (
          <button key={ty.id} className={'k-' + ty.id + (placing === ty.id ? ' on' : '')} style={{ ['--tc' as string]: ty.color }} title={t('点这里，再点白板上的位置放下「{k}」卡片（Esc 取消）；也可以双击空白处', { k: ty.name })} onClick={() => (setPlacing(placing === ty.id ? null : ty.id), setGhost(null), setBoxMode(false), setPickMode(false), wrapRef.current?.focus({ preventScroll: true }))}>
            <i />＋<span className="gb-tname"> {ty.name}</span>
          </button>
        ))}
        <button className={pickMode ? 'on' : ''} title={t('框选几张卡片一起移动（也可以按住 Shift 拖动或点卡片）')} onClick={() => (setPickMode(!pickMode), setBoxMode(false), setPlacing(null))}>⬚<span className="gb-tname"> {t('多选')}</span></button>
        <button className={boxMode ? 'on' : ''} title={t('框选几张卡片，给它们加一个注释框')} onClick={() => (setBoxMode(!boxMode), setPickMode(false))}>▭<span className="gb-tname"> {t('框选注释')}</span></button>
      </div>}
      {bar && (
        <FloatBar x={(bar.x + bar.w / 2) * view.k + view.x} top={bar.y * view.k + view.y} bottom={(bar.y + bar.h) * view.k + view.y}>
          <button onClick={() => startEdit(bar.card)}><Icon name="pen" size={16} />{t('编辑')}</button>
          <button onClick={() => (setLinkFrom(bar.id), setResizing(null))}><Icon name="network" size={16} />{t('连线')}</button>
          <button className={resizing === bar.id ? 'on' : ''} onClick={() => setResizing(resizing === bar.id ? null : bar.id)}><Icon name="resize" size={16} />{t('大小')}</button>
          {(branch.folded.has(bar.id) || branch.under(bar.id).size > 0) && <button onClick={() => toggleFold(bar)}><Icon name="layers" size={16} />{branch.folded.has(bar.id) ? t('展开') : t('折叠')}</button>}
          <button className="danger" onClick={() => (bar.card.kind === 'note' ? void dropNote(bar.id) : (void unplace(bar.id), onSelect(null)))}><Icon name="trash" size={16} />{bar.card.kind === 'note' ? t('删除') : t('移除')}</button>
          <button onClick={(e) => cardMenu(e, bar)}><Icon name="more" size={16} />{t('更多')}</button>
        </FloatBar>
      )}
      {citePop && (() => {
        const c = cards.get(citePop.card);
        const at = (row: string) => cites.get(citePop.card + '|' + row) ?? [];
        const list = [...at(citePop.row), ...(c && !citePop.row && !showsRows(c) ? c.rows.flatMap((r) => at(r.id)) : [])];
        return list.length ? (
          <CitePop
            at={citePop.at}
            list={list}
            maps={{ cards, paperMap, onOpenPdf }}
            viewOnly={viewOnly}
            onClose={() => setCitePop(null)}
            onEdit={() => onSelect(citePop.card)}
            onTakeOut={async (l) => undoStack.current.push(await takeOut(l))}
            onRemove={(l) => dropLink(l.id)}
          />
        ) : null;
      })()}
      {takeTo && (
        <div className="gb-place-hint">{takeTo.row ? t('松开：把引文附到这一条') : t('松开：把引文附到整张卡片')}</div>
      )}
      {linkFrom && (
        <div className="gb-place-hint gb-export-hint" onPointerDown={(e) => e.stopPropagation()}>
          {t('点另一张卡片，把线连过去')}
          <button onClick={() => setLinkFrom(null)}>{t('取消')}</button>
        </div>
      )}
      {touch && !viewOnly && pickMode && (
        <div className="gb-place-hint gb-export-hint" onPointerDown={(e) => e.stopPropagation()}>
          {multi.size > 1 ? t('已选 {n} 张，拖动其中一张一起移动', { n: multi.size }) : t('点几张卡片，或在空白处拖动框选')}
          {multi.size > 1 && <button onClick={() => (removeGroup([...multi].map((id) => boxes.get(id)).filter((x): x is Box => !!x)), setPickMode(false))}>{t('移除')}</button>}
          <button onClick={() => (setPickMode(false), setMulti(new Set()))}>{t('完成')}</button>
        </div>
      )}
      <div className="gb-zoom" onPointerDown={(e) => e.stopPropagation()}>
        {touch && !viewOnly && <button className="mini" title={t('撤销')} onClick={() => void undo()}><Icon name="undo" size={16} /></button>}
        <button className="mini" onClick={() => zoomCenter(1 / 1.2)}>－</button>
        <span>{Math.round(view.k * 100)}%</span>
        <button className="mini" onClick={() => zoomCenter(1.2)}>＋</button>
        <button className="mini" onClick={fit} title={t('显示全部') + ' (F)'}>⤢</button>
        <button className={'mini' + (exportSel ? ' on' : '')} title={t('导出图片：框选一块区域，保存为白底高清 PNG')} onClick={() => (setExportSel(!exportSel), setPlacing(null), setBoxMode(false), wrapRef.current?.focus({ preventScroll: true }))}>
          <Icon name="download" size={14} />
        </button>
        {!viewOnly && <button className="mini" data-tour="board-help" title={t('操作说明')} onClick={(e) => showMenu(e, HELP(touch).map((h) => ({ label: h, onClick: () => {} })))}>?</button>}
      </div>
      {exportSel && <div className="gb-export-layer" onPointerDown={exportDown} onDoubleClick={(e) => e.stopPropagation()} />}
      {exportSel && (
        <div className="gb-place-hint gb-export-hint" onPointerDown={(e) => e.stopPropagation()}>
          {t('拖动框选要导出的范围')}
          <button onClick={() => { const r = wholeBoard(); setExportSel(false); if (r) void exportRegion(r); }}>{t('整个白板')}</button>
          <button onClick={() => setExportSel(false)}>{t('取消')}</button>
        </div>
      )}
      {placing && <div className="gb-place-hint">{t('点击白板放下「{k}」卡片 · Esc 取消', { k: kindLabel(placing) })}</div>}
      {placed && !boxes.size && !viewOnly && <div className="gb-empty">{t('用左上角的按钮或双击空白处新建卡片，也可以从右侧卡片库把卡片拖进来')}</div>}
    </div>
  );
}

/** in-place editor: Enter saves (and asks for the next row), Esc cancels, clicking away saves */
/** the picked card's tools, beside the card at a finger's size whatever the zoom; always inside the board */
function FloatBar({ x, top, bottom, children }: { x: number; top: number; bottom: number; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current, box = el?.parentElement;
    if (!el || !box) return;
    const w = el.offsetWidth, h = el.offsetHeight, min = 64, max = box.clientHeight - h - 60;
    const y = top - h - 12 >= min ? top - h - 12 : bottom + 12;
    el.style.left = Math.max(8, Math.min(box.clientWidth - w - 8, x - w / 2)) + 'px';
    el.style.top = Math.max(min, Math.min(max, y)) + 'px';
  });
  return (
    <div className="gb-cardbar" ref={ref} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      {children}
    </div>
  );
}

function InlineEdit({ value, placeholder, wrap, onText, onDone }: { value: string; placeholder?: string; wrap?: boolean; onText?: (v: string) => void; onDone: (v: string | null, next?: boolean) => void }) {
  const [v, setV] = useState(value);
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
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
  const Field = wrap ? 'textarea' : 'input'; // a wrapping field is still one paragraph: Enter saves
  return (
    <Field
      ref={ref}
      className={'gb-edit' + (wrap ? ' wrap' : '')}
      value={v}
      placeholder={placeholder}
      onChange={(e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        const x = wrap ? e.target.value.replace(/\s*\n\s*/g, ' ') : e.target.value;
        setV(x), onText?.(x);
      }}
      onBlur={() => finish(v)}
      onPointerDown={(e: React.PointerEvent) => e.stopPropagation()}
      onDoubleClick={(e: React.MouseEvent) => e.stopPropagation()}
      onKeyDown={(e: React.KeyboardEvent) => {
        e.stopPropagation();
        if (e.key === 'Escape') finish(null);
        else if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.preventDefault(), finish(v, true));
      }}
    />
  );
}
