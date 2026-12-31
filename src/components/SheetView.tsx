import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { db, type Paper, type Sheet, type SheetCol, type SheetRow } from '../db';
import { downloadBlob } from '../lib/actions';
import { paperLabel } from '../lib/cards';
import { addToSheet, AUTO, autoCol, cellText, colName, newCol, parseCells, promptDeleteSheet, promptRenameSheet, writeCells, type AutoKey } from '../lib/sheets';
import { makeXlsx } from '../lib/xlsx';
import { primeKeyboard } from '../lib/keyboard';
import { askText, confirmDialog, useMenu, useStore, type MenuItem } from '../store';
import { parseRich, plainText, readRich, richHtml, writeRich, type Mark } from '../lib/rich';
import { applyMark, MarkBar, marksHere, RichText } from './Rich';
import Icon from './Icon';
import { t } from '../i18n';

const CELLS = 'application/x-rr-cells'; // copied cells with their formatting
const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
type At = { r: number; c: number; row?: string };

/** a review table: papers down the side, one column per question; worked like a spreadsheet */
export default function SheetView({ id }: { id: string }) {
  const sheet = useLiveQuery(async () => (await db.sheets.get(id)) ?? null, [id]);
  const all = useLiveQuery(() => db.sheetRows.where('sheetId').equals(id).toArray(), [id]);
  const papers = useLiveQuery(() => db.papers.toArray(), []);
  const setView = useStore((s) => s.setView);
  useEffect(() => {
    if (sheet === null) setView({ kind: 'library', filter: { kind: 'all' } }); // deleted, here or on another device
  }, [sheet]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!sheet || !all || !papers) return null;
  return <Table sheet={sheet} all={all} papers={papers} />;
}

function Table({ sheet, all, papers }: { sheet: Sheet; all: SheetRow[]; papers: Paper[] }) {
  const showMenu = useMenu((s) => s.show);
  const setView = useStore((s) => s.setView);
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
  const [anchor, setAnchor] = useState<At | null>(null); // the active cell
  const [end, setEnd] = useState<At | null>(null); // the other corner of the selection
  const [writing, setWriting] = useState(false); // the active cell is being written in
  const [caret, setCaret] = useState<Partial<Record<Mark, boolean>>>({}); // formatting at the caret meanwhile
  const [colDrag, setColDrag] = useState<{ id: string; w: number } | null>(null);
  const [colMove, setColMove] = useState<{ id: string; to: number } | null>(null); // a column being dragged, and before which one it would land
  const moved = useRef(false);
  const input = useRef<HTMLDivElement>(null);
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
  const wOf = (c: SheetCol) => (colDrag?.id === c.id ? colDrag.w : c.w);
  /** where each fixed column stands; on a narrow screen only as many as leave room to scroll the others */
  const fixed: number[] = [];
  let fixedTo = 44;
  for (const c of cols.slice(0, sheet.freeze ?? 0)) {
    if (room && fixedTo + wOf(c) > room * 0.75) break;
    fixed.push(fixedTo);
    fixedTo += wOf(c);
  }
  const fix = (i: number) => (i < fixed.length ? { cls: ' fix' + (i === fixed.length - 1 ? ' fixlast' : ''), style: { left: fixed[i] } } : { cls: '', style: undefined });
  const undo = useRef<{ row: string; col: string; v: string }[][]>([]);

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
  const box = sel && { r1: Math.min(sel.r, end?.r ?? sel.r), r2: Math.min(rows.length - 1, Math.max(sel.r, end?.r ?? sel.r)), c1: Math.min(sel.c, end?.c ?? sel.c), c2: Math.min(cols.length - 1, Math.max(sel.c, end?.c ?? sel.c)) };
  const inBox = (r: number, c: number) => !!box && r >= box.r1 && r <= box.r2 && c >= box.c1 && c <= box.c2;

  // ---- writing ----
  /** several cells at once, one step to undo */
  const write = async (cells: { row: string; col: string; v: string }[], keep = true) => {
    const was: typeof cells = [];
    for (const x of cells) held.current.add(x.row);
    await db.transaction('rw', db.sheetRows, async () => {
      for (const [row, list] of group(cells)) {
        const r = await db.sheetRows.get(row);
        if (!r) continue;
        const next = { ...r.cells };
        for (const x of list) {
          if ((next[x.col] ?? '') === x.v) continue;
          was.push({ ...x, v: next[x.col] ?? '' });
          if (x.v) next[x.col] = x.v;
          else delete next[x.col];
        }
        await db.sheetRows.update(row, { cells: next });
      }
    });
    if (keep && was.length) (undo.current.push(was), undo.current.length > 100 && undo.current.shift());
  };
  const commit = () => {
    const at = target.current, el = input.current;
    target.current = null; // saved once, however it is left
    if (at && el) (void write([{ ...at, v: readRich(el) }]), (el.innerHTML = ''));
    setWriting(false);
  };
  const giveUp = () => ((target.current = null), input.current && (input.current.innerHTML = ''), setWriting(false));
  const go = (r: number, c: number, extend = false) => {
    const at = { r: Math.max(0, Math.min(rows.length - 1, r)), c: Math.max(0, Math.min(cols.length - 1, c)) };
    if (extend) return setEnd(at);
    setAnchor({ ...at, row: rows[at.r]?.id }), setEnd(null);
  };
  const edit = () => {
    const el = input.current;
    if (!sel || !el || target.current) return;
    const c = cols[sel.c], r = rows[sel.r];
    if (c.auto) return say(t('这一列来自文献信息，请在文献详情里修改'));
    target.current = { row: r.id, col: c.id };
    el.innerHTML = richHtml(r.cells[c.id] ?? '');
    el.focus({ preventScroll: true });
    getSelection()?.selectAllChildren(el), getSelection()?.collapseToEnd();
    setWriting(true);
  };
  // the active cell holds a text field, unseen until something is typed: input methods (Chinese, Japanese) then work from the first key
  useLayoutEffect(() => {
    const el = input.current;
    if (!el || !sel) return;
    if (document.activeElement !== el && !filterAt && !adding) el.focus({ preventScroll: true });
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
    if (!td || !box) return;
    const a = td.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (a.top < b.top + 36) box.scrollTop -= b.top + 36 - a.top;
    else if (a.bottom > b.bottom) box.scrollTop += Math.min(a.bottom - b.bottom + 8, a.top - b.top - 36);
    if (sel && sel.c < fixed.length) return;
    const k = b.width / box.offsetWidth || 1, edge = b.left + fixedTo * k; // the page may be shown enlarged
    if (a.left < edge) box.scrollLeft -= (edge - a.left) / k;
    else if (a.right > b.right) box.scrollLeft += Math.min(a.right - b.right + 8, a.left - edge) / k;
  }, [sel?.r, sel?.c]);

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

  const clear = () => box && void write(range((r, c) => (c.auto ? null : { row: r.id, col: c.id, v: '' })));
  const range = <T,>(f: (r: SheetRow, c: SheetCol) => T | null): T[] => (box ? rows.slice(box.r1, box.r2 + 1).flatMap((r) => cols.slice(box.c1, box.c2 + 1).map((c) => f(r, c)).filter((x) => x !== null) as T[]) : []);
  const undoLast = async () => {
    const last = undo.current.pop();
    if (!last) return say(t('没有可撤销的操作'));
    await write(last, false);
    say(t('已撤销'));
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (!sel || e.nativeEvent.isComposing || e.keyCode === 229) return;
    const mod = e.ctrlKey || e.metaKey;
    const done = (r: number, c: number) => (e.preventDefault(), commit(), go(r, c));
    if (mod && !e.altKey && !e.shiftKey && ['b', 'i', 'u'].includes(e.key.toLowerCase())) return e.preventDefault(), format(e.key.toLowerCase() as Mark);
    if (target.current) {
      if (e.key === 'Escape') (e.preventDefault(), giveUp());
      else if (e.key === 'Enter' && (e.altKey || e.shiftKey)) {
        e.preventDefault();
        document.execCommand('insertLineBreak');
      } else if (e.key === 'Enter') done(sel.r + 1, sel.c);
      else if (e.key === 'Tab') done(sel.r, sel.c + (e.shiftKey ? -1 : 1));
      return;
    }
    const far = end ?? sel, from = e.shiftKey ? far : sel;
    const step = ({ ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] } as Record<string, [number, number]>)[e.key];
    if (step) return e.preventDefault(), go(mod && step[0] ? (step[0] < 0 ? 0 : rows.length - 1) : from.r + step[0], mod && step[1] ? (step[1] < 0 ? 0 : cols.length - 1) : from.c + step[1], e.shiftKey);
    if (mod && e.key.toLowerCase() === 'z') return e.preventDefault(), void undoLast();
    if (mod && e.key.toLowerCase() === 'a') return e.preventDefault(), setAnchor({ r: 0, c: 0 }), setEnd({ r: rows.length - 1, c: cols.length - 1 });
    if (mod) return;
    if (e.key === 'Tab') done(sel.r, sel.c + (e.shiftKey ? -1 : 1));
    else if (e.key === 'Enter' || e.key === 'F2') (e.preventDefault(), edit());
    else if (e.key === 'Delete' || e.key === 'Backspace') (e.preventDefault(), clear());
    else if (e.key === 'Escape') (e.preventDefault(), setEnd(null));
  };
  const onCopy = (e: React.ClipboardEvent, cut = false) => {
    if (target.current || !box) return;
    e.preventDefault();
    const part = <T,>(f: (r: SheetRow, c: SheetCol) => T) => rows.slice(box.r1, box.r2 + 1).map((r) => cols.slice(box.c1, box.c2 + 1).map((c) => f(r, c)));
    e.clipboardData.setData('text/plain', writeCells(part(text)));
    e.clipboardData.setData(CELLS, JSON.stringify(part((r, c) => (c.auto ? writeRich([{ text: text(r, c) }]) : raw(r, c)))));
    // for Excel and Word: the same with its formatting (line breaks stay inside the cell)
    const html = part((r, c) => (c.auto ? escHtml(text(r, c)) : richHtml(raw(r, c))).replace(/<br>|\n/g, '<br style="mso-data-placement:same-cell">'));
    e.clipboardData.setData('text/html', '<table>' + html.map((x) => '<tr>' + x.map((v) => '<td>' + v + '</td>').join('') + '</tr>').join('') + '</table>');
    if (cut) clear();
  };
  const onPaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    if (target.current) return void document.execCommand('insertText', false, e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n')); // words only
    if (!box) return;
    const kept = e.clipboardData.getData(CELLS);
    const got: string[][] = kept ? JSON.parse(kept) : parseCells(e.clipboardData.getData('text/plain')).map((x) => x.map((v) => writeRich([{ text: v }])));
    const out: { row: string; col: string; v: string }[] = [];
    let skipped = 0;
    if (got.length === 1 && got[0].length === 1) out.push(...range((r, c) => (c.auto ? (skipped++, null) : { row: r.id, col: c.id, v: got[0][0] }))); // one value fills the whole selection
    else
      got.forEach((line, y) => line.forEach((v, x) => {
        const r = rows[box.r1 + y], c = cols[box.c1 + x];
        if (r && c && !c.auto) out.push({ row: r.id, col: c.id, v });
        else if (v) skipped++;
      }));
    void write(out);
    if (skipped) say(t('有 {n} 格没有粘贴：来自文献信息的列不能改，或超出了表格', { n: skipped }));
  };

  // ---- columns ----
  const setCols = (next: SheetCol[]) => {
    // a column added or taken away among the fixed ones: the same others stay fixed
    const n = sheet.freeze ?? 0, last = cols[n - 1], kept = cols.slice(0, n).filter((c) => next.some((x) => x.id === c.id));
    const at = !last || next.length === cols.length ? n : kept.length ? Math.max(...kept.map((c) => next.findIndex((x) => x.id === c.id))) + 1 : 0;
    return db.sheets.update(sheet.id, { cols: next, freeze: at });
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
    await db.transaction('rw', db.sheetRows, async () => { for (const [i, r] of list.entries()) if (r.order !== i + 1) await db.sheetRows.update(r.id, { order: i + 1 }); });
  };
  const colMenu = (e: React.MouseEvent, c: SheetCol, i: number) => {
    const at = { x: e.clientX, y: e.clientY };
    const swap = (j: number) => { const n = [...cols]; [n[i], n[j]] = [n[j], n[i]]; void setCols(n); };
    showMenu(e, [
      { label: t('升序排列'), onClick: () => sortBy(c, 1) },
      { label: t('降序排列'), onClick: () => sortBy(c, -1) },
      { label: t('筛选…'), onClick: () => setFilterAt({ col: c, ...at }) },
      ...(filters[c.id] ? [{ label: t('取消这一列的筛选'), onClick: () => (held.current.clear(), setAnchor(null), setFilters(({ [c.id]: _, ...rest }) => rest)) }] : []),
      { divider: true, label: '' },
      ...(c.auto ? [] : [{ label: t('重命名'), onClick: async () => { const n = await askText(t('重命名'), c.name); if (n) await setCols(cols.map((x) => (x.id === c.id ? { ...x, name: n } : x))); } }]),
      { label: t('在右侧插入一列…'), onClick: () => addCol(i + 1) },
      { label: t('文献信息列'), submenu: autoMenu(i + 1) },
      ...(sheet.freeze === i + 1 ? [] : [{ label: t('固定到这一列'), onClick: () => db.sheets.update(sheet.id, { freeze: i + 1 }) }]),
      ...(sheet.freeze ? [{ label: t('取消固定列'), onClick: () => db.sheets.update(sheet.id, { freeze: 0 }) }] : []),
      { label: t('左移'), disabled: i === 0, onClick: () => swap(i - 1) },
      { label: t('右移'), disabled: i === cols.length - 1, onClick: () => swap(i + 1) },
      { divider: true, label: '' },
      c.auto
        ? { label: t('隐藏这一列'), onClick: () => setCols(cols.filter((x) => x.id !== c.id)) }
        : {
            label: t('删除这一列'), danger: true,
            onClick: async () => {
              const n = all.filter((r) => r.cells[c.id]).length;
              if (n && !(await confirmDialog(t('删除这一列'), t('删除「{name}」这一列？其中 {n} 格的内容会一起删除，无法恢复。', { name: colName(c), n })))) return;
              await db.transaction('rw', db.sheets, db.sheetRows, async () => {
                await setCols(cols.filter((x) => x.id !== c.id));
                for (const r of all) if (c.id in r.cells) { const { [c.id]: _, ...rest } = r.cells; await db.sheetRows.update(r.id, { cells: rest }); }
              });
              undo.current = [];
            },
          },
    ]);
  };
  /** drag a column by its name to another place (with a finger: hold it first, so that swiping still scrolls) */
  const moveDown = (e: React.PointerEvent, c: SheetCol) => {
    if (e.button !== 0) return;
    moved.current = false;
    const x0 = e.clientX, y0 = e.clientY, touch = e.pointerType === 'touch', id = e.pointerId;
    const strip = tableRef.current!, row = (e.currentTarget as HTMLElement).parentElement!;
    let on = false, held = !touch, to = -1, x = x0;
    const start = () => ((on = true), (moved.current = true), commit(), document.body.classList.add('col-moving'));
    const hold = touch ? window.setTimeout(() => ((held = true), start(), place()), 350) : 0;
    const place = () => {
      const r = row.getBoundingClientRect();
      const th = document.elementFromPoint(Math.max(r.left + 1, Math.min(strip.getBoundingClientRect().right - 2, x)), r.top + r.height / 2)?.closest('th');
      const i = th ? [...row.children].indexOf(th) - 1 : -1;
      if (th && i >= 0) { const b = th.getBoundingClientRect(); to = x < b.left + b.width / 2 ? i : i + 1; } else if (th) to = 0;
      else to = cols.length; // right of the last column
      setColMove({ id: c.id, to });
    };
    // near an edge the table scrolls along
    const roll = window.setInterval(() => {
      if (!on) return;
      const b = strip.getBoundingClientRect(), d = x > b.right - 40 ? 14 : x < b.left + (fixedTo * b.width) / (strip.offsetWidth || 1) + 20 && x < x0 ? -14 : 0;
      if (d) (strip.scrollLeft += d), place();
    }, 30);
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      x = ev.clientX;
      if (!on) {
        if (Math.hypot(x - x0, ev.clientY - y0) < 6) return;
        if (!held) return end();
        start();
      }
      place();
    };
    const still = (ev: TouchEvent) => on && ev.preventDefault();
    const esc = (ev: KeyboardEvent) => ev.key === 'Escape' && on && (ev.preventDefault(), ev.stopPropagation(), end());
    const end = () => {
      clearTimeout(hold), clearInterval(roll);
      window.removeEventListener('pointermove', move), window.removeEventListener('pointerup', up), window.removeEventListener('pointercancel', end);
      window.removeEventListener('touchmove', still), window.removeEventListener('keydown', esc, true);
      document.body.classList.remove('col-moving');
      setColMove(null);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      const from = cols.findIndex((k) => k.id === c.id), go = on && to >= 0 && to !== from && to !== from + 1;
      end();
      if (!go) return;
      const next = cols.filter((k) => k.id !== c.id);
      next.splice(to > from ? to - 1 : to, 0, c);
      setAnchor(null), setEnd(null);
      void setCols(next);
    };
    window.addEventListener('pointermove', move), window.addEventListener('pointerup', up), window.addEventListener('pointercancel', end);
    window.addEventListener('touchmove', still, { passive: false }), window.addEventListener('keydown', esc, true);
  };
  const resize = (e: React.PointerEvent, c: SheetCol) => {
    e.preventDefault(), e.stopPropagation();
    const th = (e.target as HTMLElement).closest('th')!;
    const k = th.getBoundingClientRect().width / th.offsetWidth || 1; // the page may be shown enlarged
    let w = c.w;
    const move = (ev: PointerEvent) => setColDrag({ id: c.id, w: (w = Math.max(48, Math.min(900, Math.round(c.w + (ev.clientX - e.clientX) / k)))) });
    const up = async () => {
      window.removeEventListener('pointermove', move), window.removeEventListener('pointerup', up), window.removeEventListener('pointercancel', up);
      if (w !== c.w) await setCols(cols.map((x) => (x.id === c.id ? { ...x, w } : x)));
      setColDrag(null);
    };
    window.addEventListener('pointermove', move), window.addEventListener('pointerup', up), window.addEventListener('pointercancel', up);
  };

  // ---- rows ----
  const rowMenu = (e: React.MouseEvent, r: SheetRow, i: number) => {
    if (!inBox(i, 0) || !box) (setAnchor({ r: i, c: 0 }), setEnd({ r: i, c: cols.length - 1 }));
    const picked = box && i >= box.r1 && i <= box.r2 ? rows.slice(box.r1, box.r2 + 1) : [r];
    const p = paperMap.get(r.paperId);
    const move = async (j: number) => { const o = rows[j]; await db.transaction('rw', db.sheetRows, async () => { await renumber(); const [a, b] = await db.sheetRows.bulkGet([r.id, o.id]); if (a && b) (await db.sheetRows.update(a.id, { order: b.order }), await db.sheetRows.update(b.id, { order: a.order })); }); setAnchor(null), setEnd(null); };
    const renumber = async () => { for (const [n, x] of sorted.entries()) if (x.order !== n + 1) await db.sheetRows.update(x.id, { order: n + 1 }); };
    showMenu(e, [
      ...(p?.hasFile ? [{ label: t('阅读 PDF'), onClick: () => openPaper(p.id) }] : []),
      { label: t('上移'), disabled: i === 0, onClick: () => move(i - 1) },
      { label: t('下移'), disabled: i === rows.length - 1, onClick: () => move(i + 1) },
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
    ]);
  };

  const exportXlsx = () => {
    commit();
    // read again, so that the cell just written is in the file
    setTimeout(async () => {
      const now = new Map((await db.sheetRows.where('sheetId').equals(sheet.id).toArray()).map((r) => [r.id, r]));
      const data = rows.map((r) => now.get(r.id) ?? r).map((r) => cols.map((c) => { const v = text(r, c); return c.auto === 'year' && /^\d{1,4}$/.test(v) ? +v : c.auto || raw(r, c) === v ? v : parseRich(raw(r, c)); }));
      downloadBlob(makeXlsx(sheet.name, cols.map((c) => ({ name: colName(c), width: c.w })), data, sheet.freeze), sheet.name.replace(/[\\/:*?"<>|]/g, '_') + '.xlsx');
      say(rows.length < all.length ? t('已导出筛选后的 {n} 行', { n: rows.length }) : t('已导出 {n} 行', { n: rows.length }));
    }, 50);
  };
  const cellDown = (e: React.PointerEvent, r: number, c: number) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.cell-edit.editing, button')) return;
    const touch = e.pointerType === 'touch';
    if (!touch) e.preventDefault();
    if (target.current) commit();
    if (e.shiftKey && sel) return setEnd({ r, c });
    go(r, c);
  };

  const marked = own();
  const all1 = (m: Mark) => marked.length > 0 && marked.every((x) => has(x.v, m));
  return (
    <div className="sheet-view">
      <div className="sheet-head">
        <h2 onDoubleClick={() => promptRenameSheet(sheet)} title={t('双击重命名')}><Icon name="grid" size={16} /> {sheet.name}</h2>
        <button className="mini" title={t('更多')} onClick={(e) => showMenu(e, [{ label: t('重命名'), onClick: () => promptRenameSheet(sheet) }, { divider: true, label: '' }, { label: t('删除整理表'), danger: true, onClick: async () => { if (await promptDeleteSheet(sheet)) setView({ kind: 'library', filter: { kind: 'all' } }); } }])}><Icon name="more" size={15} /></button>
        <span className="muted small">{rows.length < all.length ? t('{n} / {m} 篇', { n: rows.length, m: all.length }) : t('{n} 篇', { n: all.length })}</span>
        <div className="spacer" />
        <div className="search-box"><Icon name="search" size={14} /><input className="search" value={query} placeholder={t('在表中搜索…')} onChange={(e) => (held.current.clear(), setAnchor(null), setQuery(e.target.value))} /></div>
        {active.length > 0 && <button onClick={() => (held.current.clear(), setFilters({}), setAnchor(null))}><Icon name="x" size={12} /> {t('清除筛选')}</button>}
        <MarkBar className="sheet-marks" disabled={!sel || (!writing && !marked.length)} on={writing ? caret : { b: all1('b'), i: all1('i'), u: all1('u'), s: all1('s'), mark: all1('mark') }} onPick={format} />
        <button className="primary" onClick={() => setAdding(true)}><Icon name="plus" size={13} /> {t('添加文献')}</button>
        <button onClick={(e) => showMenu(e, [{ label: t('自己写的列…'), onClick: () => addCol() }, { label: t('文献信息列'), submenu: autoMenu() }])}><Icon name="plus" size={13} /> {t('列')}</button>
        <button disabled={!rows.length} onClick={exportXlsx}><Icon name="download" size={13} /> {t('导出 Excel')}</button>
      </div>
      {!all.length ? (
        <div className="sheet-empty">
          <p>{t('选择要整理的文献，每篇一行。作者、年份、标题会自动填好，其他列由你来写。')}</p>
          <button className="primary" onClick={() => setAdding(true)}><Icon name="plus" size={13} /> {t('添加文献')}</button>
        </div>
      ) : (
        <div className="sheet-scroll" ref={tableRef}>
          <table className="sheet" style={{ width: 44 + cols.reduce((s, c) => s + (colDrag?.id === c.id ? colDrag.w : c.w), 0) }}>
            <colgroup><col style={{ width: 44 }} />{cols.map((c) => <col key={c.id} style={{ width: colDrag?.id === c.id ? colDrag.w : c.w }} />)}</colgroup>
            <thead>
              <tr>
                <th className="sh-n" />
                {cols.map((c, i) => (
                  <th key={c.id} style={fix(i).style} className={(c.auto ? 'auto' : '') + (filters[c.id] ? ' filtered' : '') + fix(i).cls + (colMove?.id === c.id ? ' moving' : '') + (colMove?.to === i ? ' before' : colMove?.to === i + 1 && i === cols.length - 1 ? ' after' : '')} onPointerDown={(e) => moveDown(e, c)} onClick={(e) => (moved.current ? (moved.current = false) : colMenu(e, c, i))} onContextMenu={(e) => (moved.current ? e.preventDefault() : colMenu(e, c, i))} title={(c.auto ? t('来自文献信息') + ' · ' : '') + t('点击：排序、筛选等；按住拖动：移动列')}>
                    <span>{colName(c)}</span>
                    <i><Icon name={filters[c.id] ? 'check' : 'chevronDown'} size={11} /></i>
                    <b className="sh-size" onPointerDown={(e) => resize(e, c)} onClick={(e) => e.stopPropagation()} title={t('拖动调整列宽')} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, y) => (
                <tr key={r.id} className={r.gone && !paperMap.has(r.paperId) ? 'gone' : ''} title={r.gone && !paperMap.has(r.paperId) ? t('（文献已删除）') : undefined}>
                  <td className="sh-n" onClick={() => (commit(), setAnchor({ r: y, c: 0 }), setEnd({ r: y, c: cols.length - 1 }))} onContextMenu={(e) => rowMenu(e, r, y)}>
                    <span>{y + 1}</span>
                    <button className="mini" title={t('更多')} onClick={(e) => (e.stopPropagation(), rowMenu(e, r, y))}><Icon name="more" size={13} /></button>
                  </td>
                  {cols.map((c, x) => {
                    const on = sel?.r === y && sel.c === x;
                    return (
                      <td
                        key={c.id}
                        className={(c.auto ? 'auto' : '') + (inBox(y, x) ? ' in' : '') + (on ? ' on' : '') + fix(x).cls}
                        style={fix(x).style}
                        onPointerDown={(e) => cellDown(e, y, x)}
                        onPointerEnter={(e) => e.buttons === 1 && e.pointerType === 'mouse' && sel && !writing && !colDrag && setEnd({ r: y, c: x })}
                        onDoubleClick={() => (c.auto ? paperMap.get(r.paperId)?.hasFile ? openPaper(r.paperId) : edit() : (primeKeyboard(), edit()))}
                        onContextMenu={(e) => rowMenu(e, r, y)}
                      >
                        <div className="sh-text">{c.auto ? raw(r, c) : <RichText text={raw(r, c)} />}</div>
                        {on && (
                          <div
                            ref={input}
                            className={'rich-edit cell-edit' + (writing ? ' editing' : '')}
                            contentEditable
                            suppressContentEditableWarning
                            role="textbox"
                            aria-multiline="true"
                            aria-readonly={!!c.auto}
                            spellCheck={false}
                            aria-label={colName(c)}
                            onInput={(e) => {
                              if (c.auto) return void (!(e.nativeEvent as InputEvent).isComposing && (e.currentTarget.innerHTML = ''));
                              if (!target.current) (target.current = { row: r.id, col: c.id }), setCaret({}), setWriting(true);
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
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && <div className="muted small pad">{t('没有符合条件的文献')}</div>}
        </div>
      )}
      {all.length > 0 && <div className="sheet-foot muted small">{t('点一格直接打字；Enter 下一行，Tab 下一列，Alt+Enter 换行。可以从 Excel 复制粘贴多格，Ctrl+Z 撤销。选中格子或几个字后按 Ctrl+B 加粗、Ctrl+U 下划线、Ctrl+I 斜体。双击标题打开 PDF。')}</div>}
      {filterAt && <FilterPop key={filterAt.col.id} at={filterAt} values={[...new Set(sorted.map((r) => text(r, filterAt.col)))]} chosen={filters[filterAt.col.id]} onClose={() => setFilterAt(null)} onPick={(v) => (setAnchor(null), held.current.clear(), setFilters(({ [filterAt.col.id]: _, ...rest }) => (v ? { ...rest, [filterAt.col.id]: v } : rest)))} />}
      {adding && <AddPapers sheet={sheet} have={new Set(all.map((r) => r.paperId))} papers={papers} onClose={() => setAdding(false)} />}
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
