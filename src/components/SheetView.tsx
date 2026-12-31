import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { nanoid } from 'nanoid';
import { db, type CellStyle, type Paper, type Sheet, type SheetCol, type SheetRow } from '../db';
import { downloadBlob } from '../lib/actions';
import { paperLabel } from '../lib/cards';
import { addToSheet, AUTO, autoCol, cellText, colName, fillValue, newCol, parseCells, promptDeleteSheet, promptRenameSheet, writeCells, type AutoKey } from '../lib/sheets';
import { makeXlsx } from '../lib/xlsx';
import { primeKeyboard } from '../lib/keyboard';
import { askText, confirmDialog, useMenu, useStore, type MenuItem } from '../store';
import { parseRich, plainText, readRich, richHtml, writeRich, type Mark } from '../lib/rich';
import { applyMark, MarkBar, marksHere, RichText } from './Rich';
import { ColorPick, KeyList, SheetTabs } from './SheetParts';
import Icon from './Icon';
import { t } from '../i18n';

const CELLS = 'application/x-rr-cells2'; // copied cells with their formatting
const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const IS_NUM = /^-?\d+(\.\d+)?$/;
type At = { r: number; c: number; row?: string };
type Box = { r1: number; r2: number; c1: number; c2: number };
type Copied = { stamp: string; cells: { v: string; st?: CellStyle }[][] };
/** the last cells copied here: the menu's Paste gets only text from the clipboard, and finds their formatting here */
let lastCopied: { text: string; data: Copied } | null = null;
/** one thing to change; `a` is what was there before, filled in when it is done */
type Change =
  | { row: string; f: 'cells'; col: string; b?: string; a?: string }
  | { row: string; f: 'style'; col: string; b?: CellStyle; a?: CellStyle }
  | { row: string; f: 'order' | 'h'; b?: number; a?: number }
  | { f: 'sheet'; b: Pick<Sheet, 'cols' | 'freeze'>; a?: Pick<Sheet, 'cols' | 'freeze'> };

/** a review table: papers down the side, one column per question; worked like Google Sheets */
export default function SheetView({ id, active }: { id: string; active: boolean }) {
  const sheet = useLiveQuery(async () => (await db.sheets.get(id)) ?? null, [id]);
  const all = useLiveQuery(() => db.sheetRows.where('sheetId').equals(id).toArray(), [id]);
  const papers = useLiveQuery(() => db.papers.toArray(), []);
  if (!sheet || !all || !papers) return null;
  return <Table sheet={sheet} all={all} papers={papers} shown={active} />;
}

function Table({ sheet, all, papers, shown }: { sheet: Sheet; all: SheetRow[]; papers: Paper[]; shown: boolean }) {
  const showMenu = useMenu((s) => s.show);
  const openPaper = useStore((s) => s.openPaper);
  const setStatus = useStore((s) => s.setStatus);
  const say = (m: string) => (setStatus(m), setTimeout(() => setStatus(''), 2500));
  const paperMap = useMemo(() => new Map(papers.map((p) => [p.id, p])), [papers]);
  const cols = sheet.cols;
  const [query, setQuery] = useState('');
  /** per column: the values shown (no entry: all) */
  const [filters, setFilters] = useState<Record<string, string[]>>({});
  const [filterAt, setFilterAt] = useState<{ col: SheetCol; x: number; y: number } | null>(null);
  const [adding, setAdding] = useState(false);
  const [keys, setKeys] = useState(false);
  const [anchor, setAnchor] = useState<At | null>(null); // the active cell
  const [end, setEnd] = useState<At | null>(null); // the other corner of the selection
  const [writing, setWriting] = useState(false); // the active cell is being written in
  const [live, setLive] = useState(''); // its text so far, for the bar above
  const [caret, setCaret] = useState<Partial<Record<Mark, boolean>>>({}); // formatting at the caret meanwhile
  const [colDrag, setColDrag] = useState<{ ids: string[]; w: number } | null>(null);
  const [rowDrag, setRowDrag] = useState<{ ids: string[]; h: number } | null>(null);
  const [colMove, setColMove] = useState<{ id: string; to: number } | null>(null); // a column being dragged, and before which one it would land
  const [rowMove, setRowMove] = useState<{ ids: string[]; to: number } | null>(null);
  const [fillTo, setFillTo] = useState<Box | null>(null); // where the fill handle has been dragged to
  const [clip, setClip] = useState<{ stamp: string; rows: string[]; cols: string[]; cut: boolean } | null>(null); // the cells with the dashed frame
  const moved = useRef(false);
  const quick = useRef(false); // writing began by typing: the arrow keys leave the cell
  const tabFrom = useRef<number | null>(null); // the column Tab started from: Enter goes back to it
  const input = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0); // width of the scrolling area
  const hasRows = all.length > 0;
  useEffect(() => {
    const el = tableRef.current;
    if (!el) return;
    const o = new ResizeObserver(() => setRoom(el.clientWidth));
    o.observe(el);
    return () => o.disconnect();
  }, [hasRows]);
  const wOf = (c: SheetCol) => (colDrag?.ids.includes(c.id) ? colDrag.w : c.w);
  const hOf = (r: SheetRow) => (rowDrag?.ids.includes(r.id) ? rowDrag.h : r.h);
  /** where each fixed column stands; on a narrow screen only as many as leave room to scroll the others */
  const fixed: number[] = [];
  let fixedTo = 44;
  for (const c of cols.slice(0, sheet.freeze ?? 0)) {
    if (room && fixedTo + wOf(c) > room * 0.75) break;
    fixed.push(fixedTo);
    fixedTo += wOf(c);
  }
  const fix = (i: number) => (i < fixed.length ? { cls: ' fix' + (i === fixed.length - 1 ? ' fixlast' : ''), style: { left: fixed[i] } } : { cls: '', style: undefined });

  /** a cell as kept: the user's own columns may hold formatting (lib/rich.ts) */
  const raw = (r: SheetRow, c: SheetCol) => cellText(c, r, paperMap.get(r.paperId));
  const text = (r: SheetRow, c: SheetCol) => (c.auto ? raw(r, c) : plainText(raw(r, c)));
  const sorted = useMemo(() => [...all].sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1)), [all]);
  const active = cols.filter((c) => filters[c.id]);
  // rows written in stay until the filter is set again, whatever it says about their new text (as in Excel)
  const held = useRef(new Set<string>());
  /** the cell being written in: rows may move meanwhile (another device) */
  const target = useRef<{ row: string; col: string } | null>(null);
  const q = query.trim().toLowerCase();
  const rows = sorted.filter((r) => held.current.has(r.id) || (active.every((c) => filters[c.id].includes(text(r, c))) && (!q || cols.some((c) => text(r, c).toLowerCase().includes(q)))));

  // the active cell follows its paper when rows move
  const now = anchor?.row && rows[anchor.r]?.id !== anchor.row ? rows.findIndex((r) => r.id === anchor.row) : (anchor?.r ?? -1);
  const sel = anchor && rows[now] && cols[anchor.c] ? { r: now, c: anchor.c } : null;
  const box: Box | null = sel && { r1: Math.min(sel.r, end?.r ?? sel.r), r2: Math.min(rows.length - 1, Math.max(sel.r, end?.r ?? sel.r)), c1: Math.min(sel.c, end?.c ?? sel.c), c2: Math.min(cols.length - 1, Math.max(sel.c, end?.c ?? sel.c)) };
  const inside = (b: Box | null, r: number, c: number) => !!b && r >= b.r1 && r <= b.r2 && c >= b.c1 && c <= b.c2;
  const many = !!box && (box.r1 !== box.r2 || box.c1 !== box.c2);
  const wholeRows = !!box && box.c1 === 0 && box.c2 === cols.length - 1;
  const wholeCols = !!box && box.r1 === 0 && box.r2 === rows.length - 1;
  const range = <T,>(f: (r: SheetRow, c: SheetCol) => T | null, b = box): T[] => (b ? rows.slice(b.r1, b.r2 + 1).flatMap((r) => cols.slice(b.c1, b.c2 + 1).map((c) => f(r, c)).filter((x) => x !== null) as T[]) : []);
  const pickRows = (a: number, b = a) => (commit(), setAnchor({ r: a, c: 0, row: rows[a]?.id }), setEnd({ r: b, c: cols.length - 1 }));
  const pickCols = (a: number, b = a) => (commit(), setAnchor({ r: 0, c: a, row: rows[0]?.id }), setEnd({ r: rows.length - 1, c: b }));

  // ---- changing things, each time as one step to undo ----
  const undo = useRef<Change[][]>([]), redo = useRef<Change[][]>([]);
  const [steps, setSteps] = useState([0, 0]);
  const count = () => setSteps([undo.current.length, redo.current.length]);
  /** does the changes; returns those that made a difference with what was there before, or null when the columns are no longer as expected */
  const put = async (list: Change[], expect?: Change[]): Promise<Change[] | null> => {
    const did: Change[] = [];
    for (const x of list) if ('row' in x) held.current.add(x.row);
    const ok = await db.transaction('rw', db.sheets, db.sheetRows, async () => {
      for (const [i, x] of list.entries()) {
        if (x.f !== 'sheet') continue;
        const s = await db.sheets.get(sheet.id);
        if (!s) return false;
        const a = { cols: s.cols, freeze: s.freeze ?? 0 }, was = expect?.[i];
        if (was?.f === 'sheet' && !same(a, was.a)) return false; // changed on another device meanwhile
        if (same(a, x.b)) continue;
        await db.sheets.update(sheet.id, x.b);
        did.push({ ...x, a });
      }
      for (const [id, xs] of group(list.filter((x): x is Exclude<Change, { f: 'sheet' }> => x.f !== 'sheet'))) {
        const r = await db.sheetRows.get(id);
        if (!r) continue;
        const next = { ...r, cells: { ...r.cells }, style: { ...r.style } };
        for (const x of xs) {
          const b = x.b === '' || (x.f === 'style' && !Object.values(x.b ?? {}).some(Boolean)) ? undefined : x.b;
          const at = (x.f === 'cells' || x.f === 'style' ? next[x.f] : next) as Record<string, unknown>;
          const k = x.f === 'cells' || x.f === 'style' ? x.col : x.f;
          if (same(at[k], b)) continue;
          did.push({ ...x, b, a: at[k] } as Change);
          if (b === undefined) delete at[k];
          else at[k] = b;
        }
        if (!Object.keys(next.style).length) delete (next as SheetRow).style;
        await db.sheetRows.put(next);
      }
      return true;
    });
    return ok ? did : null;
  };
  const change = async (list: Change[]) => {
    const did = await put(list);
    if (!did?.length) return;
    undo.current.push(did);
    if (undo.current.length > 100) undo.current.shift();
    redo.current = [];
    count();
  };
  const step = async (from: Change[][], to: Change[][], done: string, none: string) => {
    commit();
    const last = from.pop();
    if (!last) return say(none);
    const back = [...last].reverse();
    const did = await put(back.map((x) => ({ ...x, b: x.a }) as Change), back.map((x) => ({ ...x, a: (x as { b?: unknown }).b }) as Change));
    if (did?.length) to.push(did);
    count();
    if (!did) return say(t('这一步无法撤销：列在其他设备上改过了'));
    const at = did.find((x) => x.f === 'cells' || x.f === 'style');
    if (at && 'col' in at) {
      const r = rows.findIndex((x) => x.id === at.row), c = cols.findIndex((x) => x.id === at.col);
      if (r >= 0 && c >= 0) go(r, c); // show where it happened
    }
    say(done);
  };
  const undoLast = () => step(undo.current, redo.current, t('已撤销'), t('没有可撤销的操作'));
  const redoLast = () => step(redo.current, undo.current, t('已重做'), t('没有可重做的操作'));
  const write = (cells: { row: string; col: string; v: string }[]) => change(cells.map((x) => ({ row: x.row, f: 'cells', col: x.col, b: x.v })));

  const commit = () => {
    const at = target.current, el = input.current;
    target.current = null; // saved once, however it is left
    if (at && el) (void write([{ ...at, v: readRich(el) }]), (el.innerHTML = ''));
    setWriting(false);
  };
  const giveUp = () => ((target.current = null), input.current && (input.current.innerHTML = ''), setWriting(false));
  const go = (r: number, c: number, extend = false) => {
    const at = { r: Math.max(0, Math.min(rows.length - 1, r)), c: Math.max(0, Math.min(cols.length - 1, c)) };
    if (extend) {
      setEnd(at);
      tableRef.current?.querySelectorAll('tbody tr')[at.r]?.children[at.c + 1]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return;
    }
    setAnchor({ ...at, row: rows[at.r]?.id }), setEnd(null);
  };
  const edit = () => {
    const el = input.current;
    if (!sel || !el || target.current) return;
    const c = cols[sel.c], r = rows[sel.r];
    if (c.auto) return say(t('这一列来自文献信息，请在文献详情里修改'));
    target.current = { row: r.id, col: c.id };
    quick.current = false;
    el.innerHTML = richHtml(r.cells[c.id] ?? '');
    el.focus({ preventScroll: true });
    getSelection()?.selectAllChildren(el), getSelection()?.collapseToEnd();
    setLive(text(r, c)), setWriting(true);
  };
  // the active cell holds a text field, unseen until something is typed: input methods (Chinese, Japanese) then work from the first key
  useLayoutEffect(() => {
    const el = input.current;
    if (!el || !sel || !shown) return;
    if (document.activeElement !== el && !filterAt && !adding && !keys && !document.activeElement?.matches('input, textarea, select')) el.focus({ preventScroll: true });
  });
  useEffect(() => {
    const look = () => target.current && document.activeElement === input.current && setCaret(marksHere());
    document.addEventListener('selectionchange', look);
    return () => document.removeEventListener('selectionchange', look);
  }, []);
  useEffect(() => {
    if (writing && !sel) giveUp(); // its row is gone (another device)
  });
  useEffect(() => {
    // keep the active cell in view, clear of the heading, the row numbers and the fixed columns
    const td = input.current?.parentElement, box = tableRef.current;
    if (!td || !box || end) return; // a whole row or column was picked: stay
    const a = td.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (a.top < b.top + 36) box.scrollTop -= b.top + 36 - a.top;
    else if (a.bottom > b.bottom) box.scrollTop += Math.min(a.bottom - b.bottom + 8, a.top - b.top - 36);
    if (sel && sel.c < fixed.length) return;
    const k = b.width / box.offsetWidth || 1, edge = b.left + fixedTo * k; // the page may be shown enlarged
    if (a.left < edge) box.scrollLeft -= (edge - a.left) / k;
    else if (a.right > b.right) box.scrollLeft += Math.min(a.right - b.right + 8, a.left - edge) / k;
  }, [sel?.r, sel?.c]);

  // another tab in front: what is being written is saved, and the table comes back at the same place
  const place = useRef([0, 0]);
  if (!shown && tableRef.current?.offsetWidth) place.current = [tableRef.current.scrollLeft, tableRef.current.scrollTop]; // still on screen: hidden once this is drawn
  useLayoutEffect(() => {
    if (!shown) return commit();
    const el = tableRef.current;
    if (el) (el.scrollLeft = place.current[0]), (el.scrollTop = place.current[1]);
  }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- formatting: the words selected while writing, else whole cells ----
  const has = (v: string, m: Mark) => parseRich(v).every((x) => x[m] || !x.text.trim());
  const own = () => range((r, c) => (!c.auto && text(r, c).trim() ? { row: r.id, col: c.id, v: raw(r, c) } : null));
  const format = (m: Mark) => {
    if (target.current) return applyMark(m), setCaret(marksHere());
    const cells = own();
    if (!cells.length) return;
    const off = cells.every((x) => has(x.v, m)); // all have it already: take it away
    void write(cells.map((x) => ({ ...x, v: writeRich(parseRich(x.v).map((y) => ({ ...y, [m]: !off }))) })));
  };
  /** the look of whole cells: the paper's own columns can have it too */
  const paint = (st: CellStyle) => (commit(), void change(range((r, c) => ({ row: r.id, f: 'style' as const, col: c.id, b: { ...r.style?.[c.id], ...st } }))));
  const unformat = () => {
    commit();
    void change(range((r, c) => ({ row: r.id, f: 'style' as const, col: c.id })).concat(own().map((x) => ({ row: x.row, f: 'cells', col: x.col, b: writeRich([{ text: plainText(x.v) }]) })) as never[]));
  };
  const clear = () => box && void write(range((r, c) => (c.auto ? null : { row: r.id, col: c.id, v: '' })));

  // ---- filling ----
  /** the cells of `from` go on into the rest of `to`, downwards / upwards or sideways */
  const fill = (from: Box, to: Box) => {
    const down = to.r1 !== from.r1 || to.r2 !== from.r2, out: Change[] = [];
    let skipped = 0;
    for (let r = to.r1; r <= to.r2; r++)
      for (let c = to.c1; c <= to.c2; c++) {
        if (inside(from, r, c)) continue;
        const line = down ? rows.slice(from.r1, from.r2 + 1).map((x) => ({ r: x, c: cols[c] })) : cols.slice(from.c1, from.c2 + 1).map((x) => ({ r: rows[r], c: x }));
        const at = down ? r - from.r1 : c - from.c1, n = line.length, src = line[((at % n) + n) % n];
        out.push({ row: rows[r].id, f: 'style', col: cols[c].id, b: src.r.style?.[src.c.id] });
        if (cols[c].auto) { skipped++; continue; }
        const got = fillValue(line.map((x) => text(x.r, x.c)), at);
        out.push({ row: rows[r].id, f: 'cells', col: cols[c].id, b: got.from < 0 ? got.v : src.c.auto ? writeRich([{ text: text(src.r, src.c) }]) : raw(src.r, src.c) });
      }
    void change(out);
    if (skipped === out.filter((x) => x.f === 'style').length && skipped) say(t('这一列来自文献信息，请在文献详情里修改'));
    setAnchor({ r: to.r1, c: to.c1, row: rows[to.r1].id }), setEnd(to.r1 === to.r2 && to.c1 === to.c2 ? null : { r: to.r2, c: to.c2 });
  };
  const fillKey = (down: boolean) => {
    if (!box) return;
    if (down) box.r2 > box.r1 ? fill({ ...box, r2: box.r1 }, box) : box.r1 > 0 && fillInto({ ...box, r1: box.r1 - 1, r2: box.r1 - 1 });
    else box.c2 > box.c1 ? fill({ ...box, c2: box.c1 }, box) : box.c1 > 0 && fillInto({ ...box, c1: box.c1 - 1, c2: box.c1 - 1 });
  };
  /** one row or column takes over from the one before it; the selection stays */
  const fillInto = (from: Box) => { const a = anchor, e = end; fill(from, { r1: from.r1, c1: from.c1, r2: box!.r2, c2: box!.c2 }), setAnchor(a), setEnd(e); };
  /** double-click on the handle: down to the end, over empty cells only */
  const fillDown = () => {
    if (!box) return;
    let r = box.r2;
    while (rows[r + 1] && cols.slice(box.c1, box.c2 + 1).every((c) => c.auto || !text(rows[r + 1], c))) r++;
    if (r > box.r2) fill(box, { ...box, r2: r });
  };

  // ---- pointer: dragging over cells, with the table scrolling along at its edges ----
  const over = (e: React.PointerEvent, at: (r: number, c: number) => void, done?: () => void) => {
    const id = e.pointerId, strip = tableRef.current!;
    let x = e.clientX, y = e.clientY, on = false;
    const look = () => {
      const b = strip.getBoundingClientRect(), k = b.width / strip.offsetWidth || 1;
      const td = document.elementFromPoint(Math.max(b.left + 2, Math.min(b.left + strip.clientWidth * k - 2, x)), Math.max(b.top + 38 * k, Math.min(b.top + strip.clientHeight * k - 2, y)))?.closest('td');
      if (td && strip.contains(td)) at((td.parentElement as HTMLTableRowElement).sectionRowIndex, Math.max(0, td.cellIndex - 1));
    };
    const roll = window.setInterval(() => {
      if (!on) return;
      const b = strip.getBoundingClientRect(), k = b.width / strip.offsetWidth || 1;
      const dx = x > b.right - 24 ? 16 : x < b.left + fixedTo * k && fixed.length < cols.length && strip.scrollLeft && x < e.clientX ? -16 : 0, dy = y > b.bottom - 20 ? 14 : y < b.top + 36 * k ? -14 : 0;
      if (dx || dy) (strip.scrollLeft += dx), (strip.scrollTop += dy), look();
    }, 30);
    const move = (ev: PointerEvent) => { if (ev.pointerId === id) ((x = ev.clientX), (y = ev.clientY), (on = on || Math.hypot(x - e.clientX, y - e.clientY) > 4), on && look()); };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      clearInterval(roll);
      window.removeEventListener('pointermove', move), window.removeEventListener('pointerup', up), window.removeEventListener('pointercancel', up);
      done?.();
    };
    window.addEventListener('pointermove', move), window.addEventListener('pointerup', up), window.addEventListener('pointercancel', up);
  };
  const cellDown = (e: React.PointerEvent, r: number, c: number) => {
    if ((e.target as HTMLElement).closest('.cell-edit.editing')) return void (quick.current = false);
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, .sh-fill')) return;
    if (e.pointerType !== 'touch') e.preventDefault();
    if (document.activeElement?.matches('input, textarea, select')) (document.activeElement as HTMLElement).blur();
    if (target.current) commit();
    tabFrom.current = null;
    if (e.shiftKey && sel) setEnd({ r, c });
    else go(r, c);
    if (e.pointerType === 'mouse') over(e, (r2, c2) => setEnd({ r: r2, c: c2 }));
  };
  const fillStart = (e: React.PointerEvent) => {
    if (e.button !== 0 || !box) return;
    e.preventDefault(), e.stopPropagation();
    const from = box;
    let to: Box | null = null;
    over(e, (r, c) => {
      const dy = r > from.r2 ? r - from.r2 : Math.min(0, r - from.r1), dx = c > from.c2 ? c - from.c2 : Math.min(0, c - from.c1);
      to = !dx && !dy ? null : Math.abs(dy) >= Math.abs(dx) ? { ...from, r1: Math.min(from.r1, r), r2: Math.max(from.r2, r) } : { ...from, c1: Math.min(from.c1, c), c2: Math.max(from.c2, c) };
      setFillTo(to);
    }, () => (setFillTo(null), to && fill(from, to)));
  };
  /** drag a column by its name or a row by its number (with a finger: hold it first, so that swiping still scrolls) */
  const dragHead = (e: React.PointerEvent, place: (x: number, y: number) => void, scroll: (x: number, y: number) => boolean, drop: () => void, off: () => void) => {
    if (e.button !== 0) return;
    moved.current = false;
    const x0 = e.clientX, y0 = e.clientY, touch = e.pointerType === 'touch', id = e.pointerId;
    let on = false, held = !touch, x = x0, y = y0;
    const start = () => ((on = true), (moved.current = true), commit(), document.body.classList.add('col-moving'));
    const hold = touch ? window.setTimeout(() => ((held = true), start(), place(x, y)), 350) : 0;
    const roll = window.setInterval(() => on && scroll(x, y) && place(x, y), 30);
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      (x = ev.clientX), (y = ev.clientY);
      if (!on) {
        if (Math.hypot(x - x0, y - y0) < 6) return;
        if (!held) return end();
        start();
      }
      place(x, y);
    };
    const still = (ev: TouchEvent) => on && ev.preventDefault();
    const esc = (ev: KeyboardEvent) => ev.key === 'Escape' && on && (ev.preventDefault(), ev.stopPropagation(), end());
    const end = () => {
      clearTimeout(hold), clearInterval(roll);
      window.removeEventListener('pointermove', move), window.removeEventListener('pointerup', up), window.removeEventListener('pointercancel', end);
      window.removeEventListener('touchmove', still), window.removeEventListener('keydown', esc, true);
      document.body.classList.remove('col-moving');
      off();
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      const go = on;
      end();
      if (go) drop();
    };
    window.addEventListener('pointermove', move), window.addEventListener('pointerup', up), window.addEventListener('pointercancel', end);
    window.addEventListener('touchmove', still, { passive: false }), window.addEventListener('keydown', esc, true);
  };
  const colDown = (e: React.PointerEvent, c: SheetCol) => {
    const strip = tableRef.current!, row = (e.currentTarget as HTMLElement).parentElement!, x0 = e.clientX;
    let to = -1;
    dragHead(e, (x) => {
      const r = row.getBoundingClientRect();
      const th = document.elementFromPoint(Math.max(r.left + 1, Math.min(strip.getBoundingClientRect().right - 2, x)), r.top + r.height / 2)?.closest('th');
      const i = th ? [...row.children].indexOf(th) - 1 : -1;
      if (th && i >= 0) { const b = th.getBoundingClientRect(); to = x < b.left + b.width / 2 ? i : i + 1; } else if (th) to = 0;
      else to = cols.length; // right of the last column
      setColMove({ id: c.id, to });
    }, (x) => {
      const b = strip.getBoundingClientRect(), d = x > b.right - 40 ? 14 : x < b.left + (fixedTo * b.width) / (strip.offsetWidth || 1) + 20 && x < x0 ? -14 : 0;
      strip.scrollLeft += d;
      return !!d;
    }, () => {
      const from = cols.findIndex((k) => k.id === c.id);
      if (to < 0 || to === from || to === from + 1) return;
      const next = cols.filter((k) => k.id !== c.id);
      next.splice(to > from ? to - 1 : to, 0, c);
      setAnchor(null), setEnd(null);
      void setCols(next);
    }, () => setColMove(null));
  };
  const rowDown = (e: React.PointerEvent, y0: number) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const strip = tableRef.current!, body = strip.querySelector('tbody')!;
    const a = wholeRows && box && y0 >= box.r1 && y0 <= box.r2 ? box.r1 : y0, picked = wholeRows && box && y0 >= box.r1 && y0 <= box.r2 ? rows.slice(box.r1, box.r2 + 1) : [rows[y0]];
    let to = -1;
    dragHead(e, (_, y) => {
      const b = strip.getBoundingClientRect(), k = b.width / strip.offsetWidth || 1;
      const yy = Math.max(b.top + 37 * k, Math.min(b.top + strip.clientHeight * k - 2, y));
      to = [...body.children].findIndex((tr) => { const r = tr.getBoundingClientRect(); return yy < r.top + r.height / 2; });
      if (to < 0) to = rows.length;
      setRowMove({ ids: picked.map((r) => r.id), to });
    }, (_, y) => {
      const b = strip.getBoundingClientRect(), d = y > b.bottom - 30 ? 12 : y < b.top + 60 ? -12 : 0;
      strip.scrollTop += d;
      return !!d;
    }, () => {
      if (to < 0 || (to >= a && to <= a + picked.length)) return;
      const ids = new Set(picked.map((r) => r.id)), rest = sorted.filter((r) => !ids.has(r.id));
      const next = rows.slice(to).find((r) => !ids.has(r.id)), prev = rows.slice(0, to).reverse().find((r) => !ids.has(r.id));
      const at = next ? rest.indexOf(next) : prev ? rest.indexOf(prev) + 1 : rest.length;
      rest.splice(at, 0, ...picked);
      void change(rest.map((r, i) => ({ row: r.id, f: 'order', b: i + 1 })));
      const first = to > a ? to - picked.length : to;
      setAnchor({ r: first, c: 0, row: picked[0].id }), setEnd({ r: first + picked.length - 1, c: cols.length - 1 });
    }, () => setRowMove(null));
  };
  /** drag a line: the width of columns or the height of rows. All of them when several are selected as a whole */
  const sizing = (e: React.PointerEvent, f: (d: { x: number; y: number }) => void, done: () => Promise<unknown> | void) => {
    e.preventDefault(), e.stopPropagation();
    const k = (tableRef.current!.getBoundingClientRect().width || 1) / (tableRef.current!.offsetWidth || 1); // the page may be shown enlarged
    const move = (ev: PointerEvent) => f({ x: (ev.clientX - e.clientX) / k, y: (ev.clientY - e.clientY) / k });
    const up = async () => {
      window.removeEventListener('pointermove', move), window.removeEventListener('pointerup', up), window.removeEventListener('pointercancel', up);
      await done();
      setColDrag(null), setRowDrag(null);
    };
    window.addEventListener('pointermove', move), window.addEventListener('pointerup', up), window.addEventListener('pointercancel', up);
  };
  const colsWith = (i: number) => (wholeCols && box && i >= box.c1 && i <= box.c2 ? cols.slice(box.c1, box.c2 + 1) : [cols[i]]);
  const rowsWith = (i: number) => (wholeRows && box && i >= box.r1 && i <= box.r2 ? rows.slice(box.r1, box.r2 + 1) : [rows[i]]);
  const resize = (e: React.PointerEvent, i: number) => {
    const ids = colsWith(i).map((c) => c.id), w0 = cols[i].w;
    let w = w0;
    sizing(e, (d) => setColDrag({ ids, w: (w = Math.max(48, Math.min(900, Math.round(w0 + d.x)))) }), () => (w !== w0 ? setCols(cols.map((x) => (ids.includes(x.id) ? { ...x, w } : x))) : undefined));
  };
  const resizeRow = (e: React.PointerEvent, i: number) => {
    const list = rowsWith(i), ids = list.map((r) => r.id), h0 = (e.target as HTMLElement).closest('tr')!.offsetHeight;
    let h = h0;
    sizing(e, (d) => setRowDrag({ ids, h: (h = Math.max(26, Math.min(900, Math.round(h0 + d.y)))) }), () => (h !== h0 ? change(ids.map((row) => ({ row, f: 'h', b: h }))) : undefined));
  };
  /** as wide as the longest line, within reason */
  const fitCols = (i: number) => {
    const pen = document.createElement('canvas').getContext('2d')!, th = tableRef.current!.querySelector('.sh-text');
    const font = th ? getComputedStyle(th).fontFamily : 'sans-serif', ids = colsWith(i).map((c) => c.id);
    void setCols(cols.map((c) => {
      if (!ids.includes(c.id)) return c;
      pen.font = '600 12.5px ' + font;
      let w = pen.measureText(colName(c)).width + 38;
      for (const r of rows) {
        pen.font = (/<b>/.test(raw(r, c)) ? '700' : '400') + ' 12.5px ' + font;
        for (const ln of text(r, c).split('\n')) w = Math.max(w, pen.measureText(ln).width + 20);
      }
      return { ...c, w: Math.max(48, Math.min(480, Math.ceil(w))) };
    }));
  };

  // ---- keyboard ----
  const leap = (r: number, c: number, dr: number, dc: number) => {
    const full = (a: number, b: number) => !!text(rows[a], cols[b]), ok = (a: number, b: number) => !!rows[a] && !!cols[b];
    if (!ok(r + dr, c + dc)) return [r, c];
    const along = full(r, c) && full(r + dr, c + dc);
    do (r += dr), (c += dc);
    while (ok(r + dr, c + dc) && (along ? full(r + dr, c + dc) : !full(r, c)));
    return [r, c];
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (!sel || !box || e.nativeEvent.isComposing || e.keyCode === 229) return;
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    const done = (r: number, c: number) => (e.preventDefault(), commit(), go(r, c));
    const tab = () => { const from = tabFrom.current ?? sel.c; done(sel.r, sel.c + (e.shiftKey ? -1 : 1)), (tabFrom.current = from); };
    const enter = (d: number) => { const c = d > 0 ? tabFrom.current ?? sel.c : sel.c; (tabFrom.current = null), done(sel.r + d, c); };
    const arrow = ({ ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] } as Record<string, [number, number]>)[e.key];
    if (mod && !e.altKey && !e.shiftKey && ['b', 'i', 'u'].includes(k)) return e.preventDefault(), format(k as Mark);
    if (e.altKey && e.shiftKey && e.code === 'Digit5') return e.preventDefault(), format('s');
    if (target.current) {
      if (e.key === 'Escape') (e.preventDefault(), giveUp());
      else if (e.key === 'Enter' && (e.altKey || mod)) (e.preventDefault(), document.execCommand('insertLineBreak'));
      else if (e.key === 'Enter') enter(e.shiftKey ? -1 : 1);
      else if (e.key === 'Tab') tab();
      else if (arrow && quick.current && !e.shiftKey && !mod && !e.altKey) ((tabFrom.current = null), done(sel.r + arrow[0], sel.c + arrow[1]));
      return;
    }
    const from = e.shiftKey ? end ?? sel : sel;
    const to = (r: number, c: number) => (e.preventDefault(), (tabFrom.current = null), go(r, c, e.shiftKey));
    if (arrow && !e.altKey) {
      const [r, c] = mod ? leap(from.r, from.c, arrow[0], arrow[1]) : [from.r + arrow[0], from.c + arrow[1]];
      return to(r, c);
    }
    const page = () => Math.max(1, Math.floor((tableRef.current!.clientHeight - 60) / ((tableRef.current!.querySelector('tbody') as HTMLElement).offsetHeight / rows.length)));
    if (e.key === 'Home') return to(mod ? 0 : from.r, 0);
    if (e.key === 'End') return to(mod ? rows.length - 1 : from.r, cols.length - 1);
    if (e.key === 'PageDown' || e.key === 'PageUp') return to(from.r + (e.key === 'PageDown' ? page() : -page()), from.c);
    if (e.key === ' ' && (mod || e.shiftKey)) return e.preventDefault(), mod ? pickCols(box.c1, box.c2) : pickRows(box.r1, box.r2);
    if (mod && !e.altKey) {
      if (k === 'z') (e.preventDefault(), void (e.shiftKey ? redoLast() : undoLast()));
      else if (k === 'y') (e.preventDefault(), void redoLast());
      else if (k === 'a') (e.preventDefault(), pickRows(0, rows.length - 1));
      else if (k === 'd') (e.preventDefault(), fillKey(true));
      else if (k === 'r' && !e.shiftKey && box.c2 > box.c1) (e.preventDefault(), fillKey(false)); // one column: the browser reloads as usual
      else if (k === '\\') (e.preventDefault(), unformat());
      else if (k === 'f') (e.preventDefault(), search.current?.focus(), search.current?.select());
      return;
    }
    if (e.key === 'Tab') tab();
    else if (e.key === 'Enter' && e.shiftKey) enter(-1);
    else if (e.key === 'Enter' && tabFrom.current !== null) enter(1);
    else if (e.key === 'Enter' || e.key === 'F2') (e.preventDefault(), edit());
    else if (e.key === 'Delete' || e.key === 'Backspace') (e.preventDefault(), clear());
    else if (e.key === 'Escape') (e.preventDefault(), setEnd(null), setClip(null));
  };

  // ---- copying: the cells get a dashed frame; those cut are emptied once they are pasted ----
  const copied = (cut: boolean) => {
    const part = <T,>(f: (r: SheetRow, c: SheetCol) => T) => rows.slice(box!.r1, box!.r2 + 1).map((r) => cols.slice(box!.c1, box!.c2 + 1).map((c) => f(r, c)));
    const stamp = nanoid(8), plain = writeCells(part(text));
    const data: Copied = { stamp, cells: part((r, c) => ({ v: c.auto ? writeRich([{ text: text(r, c) }]) : raw(r, c), st: r.style?.[c.id] })) };
    // for Excel and Word: the same with its formatting (line breaks stay inside the cell)
    const css = (s?: CellStyle) => (s ? ` style="${s.bg ? `background:${s.bg};` : ''}${s.fg ? `color:${s.fg};` : ''}${s.al ? `text-align:${s.al}` : ''}"` : '');
    const html = '<table>' + part((r, c) => `<td${css(r.style?.[c.id])}>` + (c.auto ? escHtml(text(r, c)) : richHtml(raw(r, c))).replace(/<br>|\n/g, '<br style="mso-data-placement:same-cell">') + '</td>').map((x) => '<tr>' + x.join('') + '</tr>').join('') + '</table>';
    lastCopied = { text: plain, data };
    setClip({ stamp, rows: rows.slice(box!.r1, box!.r2 + 1).map((r) => r.id), cols: cols.slice(box!.c1, box!.c2 + 1).map((c) => c.id), cut });
    return { plain, html, data };
  };
  const onCopy = (e: React.ClipboardEvent, cut = false) => {
    if (target.current || !box) return;
    e.preventDefault();
    const c = copied(cut);
    e.clipboardData.setData('text/plain', c.plain), e.clipboardData.setData('text/html', c.html), e.clipboardData.setData(CELLS, JSON.stringify(c.data));
  };
  const menuCopy = async (cut: boolean) => {
    const c = copied(cut), of = (s: string, type: string) => new Blob([s], { type });
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': of(c.plain, 'text/plain'), 'text/html': of(c.html, 'text/html') })]);
    } catch {
      setClip(null), say(t('浏览器不允许从菜单复制，请按 Ctrl+C'));
    }
  };
  const menuPaste = async () => {
    try {
      const s = (await navigator.clipboard.readText()).replace(/\r\n?/g, '\n');
      paste(s, lastCopied?.text === s ? lastCopied.data : null);
    } catch {
      say(t('浏览器不允许从菜单粘贴，请按 Ctrl+V'));
    }
  };
  const paste = (plain: string, kept: Copied | null) => {
    if (!box) return;
    const got: Copied['cells'] = kept?.cells ?? parseCells(plain).map((x) => x.map((v) => ({ v: writeRich([{ text: v }]) })));
    const gh = got.length, gw = Math.max(...got.map((x) => x.length)), h = box.r2 - box.r1 + 1, w = box.c2 - box.c1 + 1;
    const tile = h % gh === 0 && w % gw === 0; // a selection several times as large is filled with copies
    const H = tile ? h : gh, W = tile ? w : gw, out: Change[] = [];
    if (clip?.cut && kept?.stamp === clip.stamp)
      for (const row of clip.rows) for (const col of clip.cols) {
        if (cols.find((c) => c.id === col)?.auto) continue; // the paper's own details stay
        out.push({ row, f: 'cells', col }, { row, f: 'style', col });
      }
    let skipped = 0;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const g = got[y % gh][x % gw], r = rows[box.r1 + y], c = cols[box.c1 + x];
        if (!g) continue;
        if (!r || !c) { if (g.v) skipped++; continue; }
        if (kept) out.push({ row: r.id, f: 'style', col: c.id, b: g.st });
        if (!c.auto) out.push({ row: r.id, f: 'cells', col: c.id, b: g.v });
        else if (g.v) skipped++;
      }
    void change(out);
    setEnd(null), go(box.r1, box.c1);
    if (H > 1 || W > 1) setEnd({ r: Math.min(rows.length - 1, box.r1 + H - 1), c: Math.min(cols.length - 1, box.c1 + W - 1) });
    if (clip?.cut) setClip(null);
    if (skipped) say(t('有 {n} 格没有粘贴：来自文献信息的列不能改，或超出了表格', { n: skipped }));
  };
  const onPaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    if (target.current) return void document.execCommand('insertText', false, e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n')); // words only
    const kept = e.clipboardData.getData(CELLS);
    paste(e.clipboardData.getData('text/plain'), kept ? JSON.parse(kept) : null);
  };

  // ---- columns ----
  const setSheet = (b: Partial<Pick<Sheet, 'cols' | 'freeze'>>) => change([{ f: 'sheet', b: { cols, freeze: sheet.freeze ?? 0, ...b } }]);
  const setCols = (next: SheetCol[]) => {
    // a column added or taken away among the fixed ones: the same others stay fixed
    const n = sheet.freeze ?? 0, last = cols[n - 1], kept = cols.slice(0, n).filter((c) => next.some((x) => x.id === c.id));
    const at = !last || next.length === cols.length ? n : kept.length ? Math.max(...kept.map((c) => next.findIndex((x) => x.id === c.id))) + 1 : 0;
    return setSheet({ cols: next, freeze: at });
  };
  const addCol = async (at = cols.length) => {
    const n = await askText(t('新的一列'), '', t('列名，例如：理论框架'));
    if (n) await setCols([...cols.slice(0, at), newCol(n), ...cols.slice(at)]);
  };
  const autoMenu = (at = cols.length): MenuItem[] =>
    (Object.keys(AUTO) as AutoKey[]).map((k) => {
      const has = cols.some((c) => c.auto === k);
      return { label: (has ? '✓ ' : '　 ') + t(AUTO[k][0]), onClick: () => setCols(has ? cols.filter((c) => c.auto !== k) : [...cols.slice(0, at), autoCol(k), ...cols.slice(at)]) };
    });
  const sortBy = async (c: SheetCol, dir: 1 | -1) => {
    const list = [...sorted].sort((a, b) => {
      const x = text(a, c), y = text(b, c);
      if (!x || !y) return x ? -1 : y ? 1 : 0; // empty cells last either way
      return dir * x.localeCompare(y, undefined, { numeric: true });
    });
    setAnchor(null), setEnd(null);
    await change(list.map((r, i) => ({ row: r.id, f: 'order', b: i + 1 })));
  };
  const renameCol = async (c: SheetCol) => { if (c.auto) return; const n = await askText(t('重命名'), c.name); if (n) await setCols(cols.map((x) => (x.id === c.id ? { ...x, name: n } : x))); };
  const colMenu = (e: React.MouseEvent, c: SheetCol, i: number) => {
    const at = { x: e.clientX, y: e.clientY };
    if (!(wholeCols && box && i >= box.c1 && i <= box.c2)) pickCols(i);
    const swap = (j: number) => { const n = [...cols]; [n[i], n[j]] = [n[j], n[i]]; setAnchor(null), setEnd(null); void setCols(n); };
    showMenu(e, [
      { label: t('升序排列'), onClick: () => sortBy(c, 1) },
      { label: t('降序排列'), onClick: () => sortBy(c, -1) },
      { label: t('筛选…'), onClick: () => setFilterAt({ col: c, ...at }) },
      ...(filters[c.id] ? [{ label: t('取消这一列的筛选'), onClick: () => (held.current.clear(), setAnchor(null), setFilters(({ [c.id]: _, ...rest }) => rest)) }] : []),
      { divider: true, label: '' },
      ...(c.auto ? [] : [{ label: t('重命名'), onClick: () => renameCol(c) }]),
      { label: t('在左侧插入一列…'), onClick: () => addCol(i) },
      { label: t('在右侧插入一列…'), onClick: () => addCol(i + 1) },
      { label: t('文献信息列'), submenu: autoMenu(i + 1) },
      ...(sheet.freeze === i + 1 ? [] : [{ label: t('固定到这一列'), onClick: () => setSheet({ freeze: i + 1 }) }]),
      ...(sheet.freeze ? [{ label: t('取消固定列'), onClick: () => setSheet({ freeze: 0 }) }] : []),
      { label: t('列宽适应内容'), onClick: () => fitCols(i) },
      { label: t('左移'), disabled: i === 0, onClick: () => swap(i - 1) },
      { label: t('右移'), disabled: i === cols.length - 1, onClick: () => swap(i + 1) },
      { divider: true, label: '' },
      c.auto
        ? { label: t('隐藏这一列'), onClick: () => (setAnchor(null), setEnd(null), setCols(cols.filter((x) => x.id !== c.id))) }
        : {
            label: t('删除这一列'), danger: true,
            onClick: async () => {
              const n = all.filter((r) => r.cells[c.id]).length;
              if (n && !(await confirmDialog(t('删除这一列'), t('删除「{name}」这一列？其中 {n} 格的内容会一起删除，无法恢复。', { name: colName(c), n })))) return;
              setAnchor(null), setEnd(null);
              await setCols(cols.filter((x) => x.id !== c.id));
              await put(all.flatMap((r): Change[] => [{ row: r.id, f: 'cells', col: c.id }, { row: r.id, f: 'style', col: c.id }]));
              (undo.current = []), (redo.current = []), count();
            },
          },
    ]);
  };

  // ---- rows and cells ----
  const rowItems = (r: SheetRow, i: number): MenuItem[] => {
    const picked = box && i >= box.r1 && i <= box.r2 ? rows.slice(box.r1, box.r2 + 1) : [r];
    const p = paperMap.get(r.paperId);
    const swap = (j: number) => { const list = [...sorted], a = list.indexOf(r), b = list.indexOf(rows[j]); [list[a], list[b]] = [list[b], list[a]]; setAnchor(null), setEnd(null); void change(list.map((x, n) => ({ row: x.id, f: 'order', b: n + 1 }))); };
    return [
      ...(p?.hasFile ? [{ label: t('阅读 PDF'), onClick: () => openPaper(p.id) }] : []),
      { label: t('上移'), disabled: i === 0, onClick: () => swap(i - 1) },
      { label: t('下移'), disabled: i === rows.length - 1, onClick: () => swap(i + 1) },
      ...(picked.some((x) => x.h) ? [{ label: t('行高适应内容'), onClick: () => change(picked.map((x) => ({ row: x.id, f: 'h' }))) }] : []),
      { divider: true, label: '' },
      {
        label: picked.length > 1 ? t('从表中移除 {n} 行', { n: picked.length }) : t('从表中移除这一行'), danger: true,
        onClick: async () => {
          const n = picked.filter((x) => Object.values(x.cells).some(Boolean)).length;
          if (n && !(await confirmDialog(t('从表中移除'), t('移除 {n} 行？其中写的内容会一起删除，无法恢复。文献本身不会被删除。', { n: picked.length }), t('移除')))) return;
          await db.sheetRows.bulkDelete(picked.map((x) => x.id));
          setAnchor(null), setEnd(null);
        },
      },
    ];
  };
  const editItems = (): MenuItem[] => [
    { label: t('剪切'), onClick: () => menuCopy(true) },
    { label: t('复制'), onClick: () => menuCopy(false) },
    { label: t('粘贴'), onClick: () => menuPaste() },
    { divider: true, label: '' },
    { label: t('清空内容'), onClick: clear },
    { label: t('清除格式'), onClick: unformat },
    { divider: true, label: '' },
  ];
  const rowMenu = (e: React.MouseEvent, r: SheetRow, i: number) => {
    if (!(wholeRows && box && i >= box.r1 && i <= box.r2)) pickRows(i);
    // the menu acts on the selection as it will be: read when an item is chosen
    showMenu(e, late(() => [...menus.current.edit(), ...menus.current.row(r, i)]));
  };
  const cellMenu = (e: React.MouseEvent, r: SheetRow, i: number, c: number) => {
    if ((e.target as HTMLElement).closest('.cell-edit.editing')) return; // the browser's own menu for text
    if (target.current) commit();
    if (!inside(box, i, c)) go(i, c);
    showMenu(e, late(() => [...menus.current.edit(), { label: t('在左侧插入一列…'), onClick: () => addCol(c) }, { label: t('在右侧插入一列…'), onClick: () => addCol(c + 1) }, ...menus.current.row(r, i)]));
  };
  const menus = useRef({ edit: editItems, row: rowItems });
  menus.current = { edit: editItems, row: rowItems };
  const late = (get: () => MenuItem[]): MenuItem[] => get().map((x) => (x.onClick ? { ...x, onClick: () => get().find((y) => y.label === x.label)?.onClick?.() } : x));

  const exportXlsx = () => {
    commit();
    // read again, so that the cell just written is in the file
    setTimeout(async () => {
      const now = new Map((await db.sheetRows.where('sheetId').equals(sheet.id).toArray()).map((r) => [r.id, r]));
      const list = rows.map((r) => now.get(r.id) ?? r);
      const data = list.map((r) => cols.map((c) => { const v = text(r, c); return { ...r.style?.[c.id], v: c.auto === 'year' && /^\d{1,4}$/.test(v) ? +v : c.auto || raw(r, c) === v ? v : parseRich(raw(r, c)) }; }));
      downloadBlob(makeXlsx(sheet.name, cols.map((c) => ({ name: colName(c), width: c.w })), data, sheet.freeze, list.map((r) => r.h)), sheet.name.replace(/[\\/:*?"<>|]/g, '_') + '.xlsx');
      say(rows.length < all.length ? t('已导出筛选后的 {n} 行', { n: rows.length }) : t('已导出 {n} 行', { n: rows.length }));
    }, 50);
  };

  // ---- drawing ----
  const marked = own();
  const all1 = (m: Mark) => marked.length > 0 && marked.every((x) => has(x.v, m));
  const st = sel ? rows[sel.r].style?.[cols[sel.c].id] : undefined;
  const nums = many ? range((r, c) => (c.auto !== 'year' && IS_NUM.test(text(r, c)) ? +text(r, c) : null)) : [];
  const sum = nums.reduce((a, b) => a + b, 0), short = (n: number) => String(+n.toFixed(4));
  /** the sides of a cell where an area ends */
  const sides = (at: (r: number, c: number) => boolean, r: number, c: number) => (at(r, c) ? ' dash' + (at(r - 1, c) ? '' : ' dt') + (at(r + 1, c) ? '' : ' db') + (at(r, c - 1) ? '' : ' dl') + (at(r, c + 1) ? '' : ' dr') : '');
  const inClip = (r: number, c: number) => !!clip && !!rows[r] && !!cols[c] && clip.rows.includes(rows[r].id) && clip.cols.includes(cols[c].id);
  const frame = (r: number, c: number) => {
    if (!many || !box || !inside(box, r, c)) return undefined;
    const l = [r === box.r1 && 'inset 0 1px', r === box.r2 && 'inset 0 -1px', c === box.c1 && 'inset 1px 0', c === box.c2 && 'inset -1px 0'].filter(Boolean).map((x) => x + ' var(--accent)');
    return sel?.r === r && sel.c === c ? 'inset 0 0 0 2px var(--accent)' : l.join(', ') || undefined;
  };
  return (
    <div className="sheet-view" style={shown ? undefined : { display: 'none' }}>
      <div className="sheet-head">
        <h2 onDoubleClick={() => promptRenameSheet(sheet)} title={t('双击重命名')}><Icon name="grid" size={16} /> {sheet.name}</h2>
        <button className="mini" title={t('更多')} onClick={(e) => showMenu(e, [{ label: t('重命名'), onClick: () => promptRenameSheet(sheet) }, { divider: true, label: '' }, { label: t('删除整理表'), danger: true, onClick: () => promptDeleteSheet(sheet) }])}><Icon name="more" size={15} /></button>
        <span className="muted small">{rows.length < all.length ? t('{n} / {m} 篇', { n: rows.length, m: all.length }) : t('{n} 篇', { n: all.length })}</span>
        <div className="spacer" />
        <button className="primary" onClick={() => setAdding(true)}><Icon name="plus" size={13} /> {t('添加文献')}</button>
        <button disabled={!rows.length} onClick={exportXlsx}><Icon name="download" size={13} /> {t('导出 Excel')}</button>
      </div>
      {!all.length ? (
        <div className="sheet-empty">
          <p>{t('选择要整理的文献，每篇一行。作者、年份、标题会自动填好，其他列由你来写。')}</p>
          <button className="primary" onClick={() => setAdding(true)}><Icon name="plus" size={13} /> {t('添加文献')}</button>
        </div>
      ) : (
        <>
          <div className="sheet-tools" onPointerDown={(e) => !(e.target as HTMLElement).closest('input') && e.preventDefault()} onMouseDown={(e) => !(e.target as HTMLElement).closest('input') && e.preventDefault()}>
            <button disabled={!steps[0]} title={t('撤销 (Ctrl+Z)')} aria-label={t('撤销 (Ctrl+Z)')} onClick={undoLast}><Icon name="undo" size={15} /></button>
            <button disabled={!steps[1]} title={t('重做 (Ctrl+Y)')} aria-label={t('重做 (Ctrl+Y)')} className="flip" onClick={redoLast}><Icon name="undo" size={15} /></button>
            <s />
            <MarkBar className="sheet-marks" disabled={!sel || (!writing && !marked.length)} on={writing ? caret : { b: all1('b'), i: all1('i'), u: all1('u'), s: all1('s'), mark: all1('mark') }} onPick={format} />
            <s />
            <ColorPick kind="fg" value={st?.fg} disabled={!sel} onPick={(fg) => paint({ fg })} />
            <ColorPick kind="bg" value={st?.bg} disabled={!sel} onPick={(bg) => paint({ bg })} />
            <s />
            {([[undefined, 'alignLeft', '左对齐'], ['center', 'alignCenter', '居中对齐'], ['right', 'alignRight', '右对齐']] as const).map(([al, icon, n]) => (
              <button key={icon} disabled={!sel} className={sel && st?.al === al ? 'on' : ''} title={t(n)} aria-label={t(n)} onClick={() => paint({ al })}><Icon name={icon} size={15} /></button>
            ))}
            <button disabled={!sel} title={t('清除格式') + ' (Ctrl+\\)'} aria-label={t('清除格式')} onClick={unformat}><Icon name="clearFormat" size={15} /></button>
            <s />
            <button className="wide" onClick={(e) => showMenu(e, [{ label: t('自己写的列…'), onClick: () => addCol() }, { label: t('文献信息列'), submenu: autoMenu() }])}><Icon name="plus" size={13} /> {t('列')}</button>
            <div className="spacer" />
            {active.length > 0 && <button className="wide" onClick={() => (held.current.clear(), setFilters({}), setAnchor(null))}><Icon name="x" size={12} /> {t('清除筛选')}</button>}
            <div className="search-box"><Icon name="search" size={14} /><input ref={search} className="search" value={query} placeholder={t('在表中搜索…')} onChange={(e) => (held.current.clear(), setAnchor(null), setEnd(null), setQuery(e.target.value))} onKeyDown={(e) => e.key === 'Escape' && (setQuery(''), e.currentTarget.blur())} /></div>
            <button title={t('快捷键')} aria-label={t('快捷键')} onClick={() => setKeys(true)}><Icon name="keyboard" size={16} /></button>
          </div>
          <div className="sheet-bar">
            <span className="sb-at">{sel && (many ? t('{r} 行 × {c} 列', { r: box!.r2 - box!.r1 + 1, c: box!.c2 - box!.c1 + 1 }) : colName(cols[sel.c]) + ' ' + (sel.r + 1))}</span>
            <div className={'sb-text' + (sel && !cols[sel.c].auto ? ' own' : '')} onClick={() => sel && !cols[sel.c].auto && (primeKeyboard(), edit())}>{sel && (writing ? live : cols[sel.c].auto ? raw(rows[sel.r], cols[sel.c]) : <RichText text={raw(rows[sel.r], cols[sel.c])} />)}</div>
          </div>
          <div className="sheet-scroll" ref={tableRef} style={{ scrollPadding: `36px 8px 8px ${fixedTo}px` }}>
            <table className="sheet" style={{ width: 44 + cols.reduce((s, c) => s + wOf(c), 0) }}>
              <colgroup><col style={{ width: 44 }} />{cols.map((c) => <col key={c.id} style={{ width: wOf(c) }} />)}</colgroup>
              <thead>
                <tr>
                  <th className="sh-n" title={t('全选')} onClick={() => rows.length && pickRows(0, rows.length - 1)} />
                  {cols.map((c, i) => (
                    <th
                      key={c.id}
                      style={fix(i).style}
                      className={(c.auto ? 'auto' : '') + (filters[c.id] ? ' filtered' : '') + fix(i).cls + (box && i >= box.c1 && i <= box.c2 ? (wholeCols ? ' lit all' : ' lit') : '') + (colMove?.id === c.id ? ' moving' : '') + (colMove?.to === i ? ' before' : colMove?.to === i + 1 && i === cols.length - 1 ? ' after' : '')}
                      onPointerDown={(e) => !(e.target as HTMLElement).closest('i') && colDown(e, c)}
                      onClick={(e) => (moved.current ? (moved.current = false) : e.shiftKey && sel ? pickCols(sel.c, i) : rows.length && pickCols(i))}
                      onDoubleClick={() => renameCol(c)}
                      onContextMenu={(e) => (moved.current ? e.preventDefault() : colMenu(e, c, i))}
                      title={(c.auto ? t('来自文献信息') + ' · ' : '') + t('点击选中整列，按住拖动可移动')}
                    >
                      <span>{colName(c)}</span>
                      <i title={t('排序、筛选等')} onClick={(e) => (e.stopPropagation(), colMenu(e, c, i))} onDoubleClick={(e) => e.stopPropagation()}><Icon name={filters[c.id] ? 'check' : 'chevronDown'} size={12} /></i>
                      <b className="sh-size" onPointerDown={(e) => resize(e, i)} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => (e.stopPropagation(), fitCols(i))} title={t('拖动调整列宽')} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, y) => {
                  const gone = r.gone && !paperMap.has(r.paperId), h = hOf(r);
                  return (
                    <tr key={r.id} className={(gone ? 'gone' : '') + (rowMove?.ids.includes(r.id) ? ' moving' : '') + (rowMove?.to === y ? ' before' : rowMove?.to === y + 1 && y === rows.length - 1 ? ' after' : '')} title={gone ? t('（文献已删除）') : undefined}>
                      <td className={'sh-n' + (box && y >= box.r1 && y <= box.r2 ? (wholeRows ? ' lit all' : ' lit') : '')} title={t('点击选中整行，按住拖动可移动')} onPointerDown={(e) => rowDown(e, y)} onClick={(e) => (moved.current ? (moved.current = false) : e.shiftKey && sel ? pickRows(sel.r, y) : pickRows(y))} onContextMenu={(e) => (moved.current ? e.preventDefault() : rowMenu(e, r, y))}>
                        <span>{y + 1}</span>
                        <b className="sh-rsize" onPointerDown={(e) => resizeRow(e, y)} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => (e.stopPropagation(), void change(rowsWith(y).map((x) => ({ row: x.id, f: 'h' }))))} title={t('拖动调整行高')} />
                      </td>
                      {cols.map((c, x) => {
                        const on = sel?.r === y && sel.c === x, s = r.style?.[c.id];
                        const look = { background: s?.bg, color: s?.fg, textAlign: s?.al };
                        return (
                          <td
                            key={c.id}
                            className={(c.auto ? 'auto' : '') + (many && inside(box, y, x) ? ' in' : '') + (on ? ' on' : '') + fix(x).cls + (fillTo ? sides((a, b) => inside(fillTo, a, b), y, x) : sides(inClip, y, x))}
                            style={{ ...fix(x).style, backgroundColor: s?.bg, boxShadow: frame(y, x) }}
                            onPointerDown={(e) => cellDown(e, y, x)}
                            onDoubleClick={(e) => !(e.target as HTMLElement).closest('.editing, .sh-fill') && (c.auto ? paperMap.get(r.paperId)?.hasFile ? openPaper(r.paperId) : edit() : (primeKeyboard(), edit()))}
                            onContextMenu={(e) => cellMenu(e, r, y, x)}
                          >
                            <div className={'sh-text' + (h ? ' set' : '')} style={{ color: s?.fg, textAlign: s?.al, height: h ? h - 1 : undefined }}>{c.auto ? raw(r, c) : <RichText text={raw(r, c)} />}</div>
                            {on && (
                              <div
                                ref={input}
                                className={'rich-edit cell-edit' + (writing ? ' editing' : '')}
                                style={writing ? look : undefined}
                                contentEditable
                                suppressContentEditableWarning
                                role="textbox"
                                aria-multiline="true"
                                aria-readonly={!!c.auto}
                                spellCheck={false}
                                aria-label={colName(c)}
                                onInput={(e) => {
                                  if (c.auto) return void (!(e.nativeEvent as InputEvent).isComposing && ((e.currentTarget.innerHTML = ''), say(t('这一列来自文献信息，请在文献详情里修改'))));
                                  if (!target.current) (target.current = { row: r.id, col: c.id }), (quick.current = true), setCaret({}), setEnd(null), setWriting(true);
                                  setLive(e.currentTarget.innerText);
                                }}
                                onCompositionEnd={(e) => c.auto && (e.currentTarget.innerHTML = '')}
                                onKeyDown={onKey}
                                onCopy={(e) => onCopy(e)}
                                onCut={(e) => onCopy(e, true)}
                                onPaste={onPaste}
                                onDrop={(e) => e.preventDefault()}
                                onBlur={commit}
                              />
                            )}
                            {box && !writing && !fillTo && y === box.r2 && x === box.c2 && <b className="sh-fill" title={t('拖动填充；双击填到底')} onPointerDown={fillStart} onDoubleClick={(e) => (e.stopPropagation(), fillDown())} />}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!rows.length && <div className="muted small pad">{t('没有符合条件的文献')}</div>}
          </div>
        </>
      )}
      <div className="sheet-foot muted small">
        <SheetTabs id={sheet.id} />
        {many && <span className="sf-sum">{t('已选 {n} 格', { n: (box!.r2 - box!.r1 + 1) * (box!.c2 - box!.c1 + 1) })}{nums.length > 1 && ' · ' + t('合计 {s} · 平均 {a}', { s: short(sum), a: short(sum / nums.length) })}</span>}
      </div>
      {filterAt && <FilterPop key={filterAt.col.id} at={filterAt} values={[...new Set(sorted.map((r) => text(r, filterAt.col)))]} chosen={filters[filterAt.col.id]} onClose={() => setFilterAt(null)} onPick={(v) => (setAnchor(null), setEnd(null), held.current.clear(), setFilters(({ [filterAt.col.id]: _, ...rest }) => (v ? { ...rest, [filterAt.col.id]: v } : rest)))} />}
      {adding && <AddPapers sheet={sheet} have={new Set(all.map((r) => r.paperId))} papers={papers} onClose={() => setAdding(false)} />}
      {keys && <KeyList onClose={() => setKeys(false)} />}
    </div>
  );
}

function group<T extends { row: string }>(list: T[]) {
  const m = new Map<string, T[]>();
  for (const x of list) m.set(x.row, [...(m.get(x.row) ?? []), x]);
  return m;
}

/** which values of a column are shown, as in Excel's filter */
function FilterPop({ at, values, chosen, onPick, onClose }: { at: { x: number; y: number }; values: string[]; chosen?: string[]; onPick: (v: string[] | null) => void; onClose: () => void }) {
  const [on, setOn] = useState(() => new Set(chosen ?? values));
  const [q, setQ] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const list = [...values].sort((a, b) => (!a ? 1 : !b ? -1 : a.localeCompare(b, undefined, { numeric: true }))).filter((v) => v.toLowerCase().includes(q.trim().toLowerCase()));
  useLayoutEffect(() => {
    const el = ref.current!;
    el.style.left = Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, at.x)) + 'px';
    el.style.top = Math.max(8, Math.min(innerHeight - el.offsetHeight - 8, at.y)) + 'px';
  });
  const all = list.every((v) => on.has(v));
  const ok = () => {
    // searching and pressing OK shows what was found, as in Excel
    const v = q.trim() ? list.filter((x) => on.has(x)) : [...on];
    onPick(v.length === values.length ? null : v), onClose();
  };
  return (
    <div className="sheet-back" onPointerDown={(e) => e.target === e.currentTarget && onClose()} onKeyDown={(e) => (e.key === 'Escape' ? onClose() : e.key === 'Enter' && !e.nativeEvent.isComposing && ok())}>
      <div className="sheet-filter" ref={ref}>
        <input autoFocus value={q} placeholder={t('搜索')} onChange={(e) => setQ(e.target.value)} />
        <label><input type="checkbox" checked={all && list.length > 0} onChange={() => setOn((s) => { const n = new Set(s); list.forEach((v) => (all ? n.delete(v) : n.add(v))); return n; })} /> {t('全选')}</label>
        <div className="sf-list">
          {list.slice(0, 500).map((v) => (
            <label key={v} title={v}><input type="checkbox" checked={on.has(v)} onChange={() => setOn((s) => { const n = new Set(s); n.has(v) ? n.delete(v) : n.add(v); return n; })} /> <span>{v || t('（空白）')}</span></label>
          ))}
        </div>
        <div className="row gap end">
          <button onClick={onClose}>{t('取消')}</button>
          <button className="primary" disabled={!(q.trim() ? list.some((v) => on.has(v)) : on.size)} onClick={ok}>{t('确定')}</button>
        </div>
      </div>
    </div>
  );
}

/** choose papers of the library, or a whole collection, for the table */
function AddPapers({ sheet, have, papers, onClose }: { sheet: Sheet; have: Set<string>; papers: Paper[]; onClose: () => void }) {
  const collections = useLiveQuery(() => db.collections.toArray(), []) ?? [];
  const [q, setQ] = useState('');
  const [coll, setColl] = useState('');
  const [on, setOn] = useState<Set<string>>(() => new Set());
  const path = (id: string): string => { const c = collections.find((x) => x.id === id); return c ? (c.parentId ? path(c.parentId) + ' / ' : '') + c.name : ''; };
  const s = q.trim().toLowerCase();
  const list = papers
    .filter((p) => (!coll || p.collectionIds.includes(coll)) && (!s || (p.title + ' ' + p.authors.join(' ') + ' ' + (p.year ?? '') + ' ' + p.tags.join(' ')).toLowerCase().includes(s)))
    .sort((a, b) => b.addedAt - a.addedAt);
  const free = list.filter((p) => !have.has(p.id));
  const all = free.length > 0 && free.every((p) => on.has(p.id));
  const add = async () => (await addToSheet(sheet.id, papers.filter((p) => on.has(p.id)).map((p) => p.id)), onClose());
  return (
    <div className="modal-back" onMouseDown={onClose} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="modal sheet-add" onMouseDown={(e) => e.stopPropagation()}>
        <h3>{t('添加文献')}</h3>
        <div className="row gap">
          <input autoFocus value={q} placeholder={t('搜索标题、作者、标签…')} onChange={(e) => setQ(e.target.value)} />
          <select value={coll} onChange={(e) => setColl(e.target.value)}>
            <option value="">{t('全部文献')}</option>
            {[...collections].map((c) => ({ id: c.id, n: path(c.id) })).sort((a, b) => a.n.localeCompare(b.n)).map((c) => <option key={c.id} value={c.id}>{c.n}</option>)}
          </select>
        </div>
        <label className="sa-all"><input type="checkbox" checked={all} disabled={!free.length} onChange={() => setOn((o) => { const n = new Set(o); free.forEach((p) => (all ? n.delete(p.id) : n.add(p.id))); return n; })} /> {t('全选（{n} 篇）', { n: free.length })}</label>
        <div className="sa-list">
          {list.slice(0, 1000).map((p) => (
            <label key={p.id} className={have.has(p.id) ? 'had' : ''}>
              <input type="checkbox" disabled={have.has(p.id)} checked={have.has(p.id) || on.has(p.id)} onChange={() => setOn((o) => { const n = new Set(o); n.has(p.id) ? n.delete(p.id) : n.add(p.id); return n; })} />
              <span><b>{paperLabel(p)}</b> {p.title}{have.has(p.id) && <i className="muted"> {t('已在表中')}</i>}</span>
            </label>
          ))}
          {!list.length && <div className="muted small pad">{t('没有找到')}</div>}
        </div>
        <div className="row gap end">
          <button onClick={onClose}>{t('取消')}</button>
          <button className="primary" disabled={!on.size} onClick={add}>{on.size ? t('添加 {n} 篇', { n: on.size }) : t('添加')}</button>
        </div>
      </div>
    </div>
  );
}
