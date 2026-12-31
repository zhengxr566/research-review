import type { OutlineEntry } from '../db';

/** does the entry have others under it? */
export const hasKids = (list: OutlineEntry[], i: number) => i + 1 < list.length && list[i + 1].level > list[i].level;

/** the entries above entry i, from the nearest one up */
export function ancestors(list: OutlineEntry[], i: number): number[] {
  const out: number[] = [];
  let level = list[i]?.level ?? 0;
  for (let j = i - 1; j >= 0 && level > 0; j--) if (list[j].level < level) out.push(j), (level = list[j].level);
  return out;
}

// ---- folded entries: per paper, on this device ----
/** an entry is known by what it says, so that adding or deleting others does not fold the wrong one */
export const foldKey = (e: OutlineEntry) => `${e.level}|${e.page}|${e.title}`;
const K = 'rr.tocFold';
const read = (): Record<string, string[]> => {
  try {
    return JSON.parse(localStorage.getItem(K) || '{}');
  } catch {
    return {};
  }
};
export const loadFolds = (paperId: string) => new Set(read()[paperId] ?? []);
export function saveFolds(paperId: string, folds: Set<string>) {
  const all = read();
  if (folds.size) all[paperId] = [...folds];
  else delete all[paperId];
  localStorage.setItem(K, JSON.stringify(all));
}

// ---- levels from the numbers of the headings: 1. / 1.1 / （1） / ① ----
const N = '[0-9０-９]';
const STYLES: [string, RegExp][] = [
  ['num3', new RegExp(`^${N}{1,2}[.．\\-－]${N}{1,2}[.．\\-－]${N}{1,2}(?!${N})`)],
  ['num2', new RegExp(`^${N}{1,2}[.．\\-－]${N}{1,2}(?!${N})`)],
  ['paren', new RegExp(`^(?:[（(]\\s*(?:${N}{1,2}|[a-zA-Z]|[一二三四五六七八九十]{1,3})\\s*[)）]|${N}{1,2}[)）])`)],
  ['circle', /^[①-⑳]/],
  ['chapter', new RegExp(`^(?:第\\s*(?:${N}{1,2}|[一二三四五六七八九十]{1,3})\\s*[章部編编]|chapter\\s+${N}{1,2})`, 'i')],
  ['roman', /^(?:[IVX]{1,5}[.．\s]|[Ⅰ-Ⅻ])/],
  ['num1', new RegExp(`^${N}{1,2}(?:[.．、\\s]|(?![0-9０-９年月日%％]))`)],
];
const styleOf = (title: string) => STYLES.find(([, re]) => re.test(title.trim()))?.[0];

/** the level a heading takes by its number, coming after `before`; undefined: it has no number */
export function levelByNumber(before: OutlineEntry[], title: string): number | undefined {
  const s = styleOf(title);
  if (!s) return undefined;
  const last = before.length - 1;
  if (last < 0) return 0;
  // the same kind of number as the entry before or one above it: a sibling of that one; otherwise one step down
  const same = [last, ...ancestors(before, last)].find((i) => styleOf(before[i].title) === s);
  if (same !== undefined) return before[same].level;
  return styleOf(before[last].title) ? before[last].level + 1 : before[last].level;
}
/** the whole list with its levels made from the numbers; null: nothing would change */
export function levelAll(list: OutlineEntry[]): OutlineEntry[] | null {
  const out: OutlineEntry[] = [];
  for (const e of list) out.push({ ...e, level: levelByNumber(out, e.title) ?? 0 });
  return out.some((e, i) => e.level !== list[i].level) ? out : null;
}
