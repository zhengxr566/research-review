/** Review tables: one row per paper, bibliographic columns filled from the library, further columns written by the user. */
import { nanoid } from 'nanoid';
import { db, type Paper, type Sheet, type SheetCol, type SheetRow } from '../db';
import { authorShort, paperType, typeLabel } from './citation';
import { askText, confirmDialog } from '../store';
import { t } from '../i18n';

export type AutoKey = 'authors' | 'year' | 'title' | 'journal' | 'type' | 'doi' | 'tags' | 'abstract';
/** the columns the library fills in: their name and first width */
export const AUTO: Record<AutoKey, [string, number]> = {
  authors: ['作者', 120], year: ['年份', 64], title: ['标题', 260], journal: ['期刊', 150], type: ['类型', 90], doi: ['DOI', 160], tags: ['标签', 120], abstract: ['摘要', 320],
};
export const colName = (c: SheetCol) => (c.auto ? t(AUTO[c.auto as AutoKey]?.[0] ?? c.auto) : c.name || t('（无标题）'));

const autoCol = (k: AutoKey): SheetCol => ({ id: k, auto: k, w: AUTO[k][1] });
export const newCol = (name: string): SheetCol => ({ id: nanoid(8), name, w: 200 });
export { autoCol };

export const cellText = (c: SheetCol, r: SheetRow, p?: Paper): string => {
  if (!c.auto) return r.cells[c.id] ?? '';
  if (!p) return c.auto === 'authors' ? r.gone?.authors ?? '' : c.auto === 'year' ? r.gone?.year ?? '' : c.auto === 'title' ? r.gone?.title ?? '' : '';
  switch (c.auto as AutoKey) {
    case 'authors': return authorShort(p);
    case 'year': return p.year ? String(p.year) : '';
    case 'title': return p.title;
    case 'journal': return p.journal ?? '';
    case 'type': return typeLabel(paperType(p));
    case 'doi': return p.doi ?? '';
    case 'tags': return p.tags.join(', ');
    case 'abstract': return p.abstract ?? '';
    default: return '';
  }
};

export async function createSheet(name: string, folderId: string | null = null) {
  const id = nanoid();
  const cols = [autoCol('authors'), autoCol('year'), autoCol('title'), ...['研究目的', '研究方法', '研究对象', '主要结论', '不足与启发'].map((n) => newCol(t(n)))];
  await db.sheets.add({ id, name: name.trim(), cols, folderId, order: Date.now(), createdAt: Date.now() });
  return id;
}
export async function promptNewSheet(folderId: string | null = null) {
  const n = await askText(t('新建整理表'), '', t('例如：先行研究整理'));
  return n ? createSheet(n, folderId) : null;
}
export async function promptRenameSheet(s: Sheet) {
  const n = await askText(t('重命名'), s.name);
  if (n) await db.sheets.update(s.id, { name: n });
}
export async function promptDeleteSheet(s: Sheet) {
  if (!(await confirmDialog(t('删除整理表'), t('删除整理表「{name}」？表里写的内容会一起删除，文献本身不会被删除。', { name: s.name })))) return false;
  await db.transaction('rw', db.sheets, db.sheetRows, async () => {
    await db.sheetRows.where('sheetId').equals(s.id).delete();
    await db.sheets.delete(s.id);
  });
  return true;
}

export const rowId = (sheetId: string, paperId: string) => sheetId + '|' + paperId;

/** papers become rows at the end of the table; those already in it stay as they are. Returns how many are new. */
export async function addToSheet(sheetId: string, paperIds: string[]) {
  return db.transaction('rw', db.sheetRows, async () => {
    const rows = await db.sheetRows.where('sheetId').equals(sheetId).toArray();
    const have = new Set(rows.map((r) => r.paperId));
    let order = Math.max(0, ...rows.map((r) => r.order));
    const add = [...new Set(paperIds)].filter((id) => !have.has(id)).map((paperId): SheetRow => ({ id: rowId(sheetId, paperId), sheetId, paperId, order: ++order, cells: {} }));
    await db.sheetRows.bulkAdd(add);
    return add.length;
  });
}

/** papers are about to be deleted: rows holding them keep what was written, and remember which paper it was; empty rows go */
export async function papersLeaving(ids: string[]) {
  const gone = new Set(ids);
  const rows = await db.sheetRows.filter((r) => gone.has(r.paperId)).toArray();
  const papers = new Map((await db.papers.bulkGet(ids)).filter(Boolean).map((p) => [p!.id, p!]));
  for (const r of rows) {
    const p = papers.get(r.paperId);
    if (!Object.values(r.cells).some((v) => v)) await db.sheetRows.delete(r.id);
    else if (p) await db.sheetRows.update(r.id, { gone: { authors: authorShort(p), year: p.year ? String(p.year) : '', title: p.title } });
  }
}

/** cells copied from Excel or this table: tabs between cells, lines between rows, quotes around cells holding either */
export function parseCells(s: string): string[][] {
  const out: string[][] = [[]];
  let v = '', q = false, start = true;
  s = s.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch !== '"') v += ch;
      else if (s[i + 1] === '"') (v += '"', i++);
      else q = false;
    } else if (ch === '"' && start) (q = true), (start = false);
    else if (ch === '\t' || ch === '\n') {
      out[out.length - 1].push(v), (v = ''), (start = true);
      if (ch === '\n') out.push([]);
    } else (v += ch), (start = false);
  }
  out[out.length - 1].push(v);
  return out;
}
export const writeCells = (rows: string[][]) => rows.map((r) => r.map((v) => (/["\t\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v)).join('\t')).join('\n');

/** the same table once more, right after this one */
export async function copySheet(s: Sheet) {
  const id = nanoid();
  await db.transaction('rw', db.sheets, db.sheetRows, async () => {
    const next = (await db.sheets.toArray()).filter((x) => x.order > s.order).sort((a, b) => a.order - b.order)[0];
    await db.sheets.add({ ...s, id, name: t('{name} 的副本', { name: s.name }), order: next ? (s.order + next.order) / 2 : s.order + 1, createdAt: Date.now() });
    const rows = await db.sheetRows.where('sheetId').equals(s.id).toArray();
    await db.sheetRows.bulkAdd(rows.map((r) => ({ ...r, id: rowId(id, r.paperId), sheetId: id })));
  });
  return id;
}
export const swapSheets = (list: Sheet[], i: number, j: number) =>
  db.transaction('rw', db.sheets, async () => {
    await db.sheets.update(list[i].id, { order: list[j].order });
    await db.sheets.update(list[j].id, { order: list[i].order });
  });

/** what filling writes: numbers in even steps go on (1, 2 → 3, 4), anything else repeats. at: place counted from the first source cell, may be negative */
export function fillValue(src: string[], at: number): { v: string; from: number } {
  const n = src.length, from = ((at % n) + n) % n;
  const num = src.map((v) => (/^-?\d{1,12}(\.\d{1,6})?$/.test(v) ? +v : NaN));
  const step = num[1] - num[0];
  if (n > 1 && num.every((v, i) => !i || Math.abs(v - num[i - 1] - step) < 1e-9)) return { v: String(+(num[0] + step * at).toFixed(6)), from: -1 };
  return { v: src[from], from };
}
