/** Citations kept inside a card (small tags after its entries): which ones a place has, their wording, and how the tags are laid out. */
import type { Card, CardLink, Paper } from '../db';
import { paperLabel } from './cards';

export const CITE_H = 18; // one line of tags
const GAP = 4, PAD = 6;
export const CITE_FONT = "'Inter Variable', 'Segoe UI', -apple-system, Meiryo, 'Meiryo UI', 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', sans-serif";

/** the tags of a place, laid out: which tag goes where, and how many did not fit */
export interface TagLayout {
  tags: { l: CardLink; text: string; x: number; line: number; w: number }[];
  more?: { n: number; x: number; line: number; w: number };
  lines: number;
  inline?: boolean; // an entry's tags that fit after its text
}

let ctx: CanvasRenderingContext2D | null = null;
export const textWidth = (s: string, px: number) => {
  ctx ??= document.createElement('canvas').getContext('2d')!;
  ctx.font = `400 ${px}px ${CITE_FONT}`;
  return Math.ceil(ctx.measureText(s).width) + 1;
};
const tagW = (s: string) => textWidth(s, 10.5) + PAD * 2;

export const citeLabel = (l: CardLink, cards: Map<string, Card>, papers: Map<string, Paper>) => {
  const s = cards.get(l.from);
  const p = s?.paperId ? papers.get(s.paperId) : undefined;
  return ((p && paperLabel(p)) || s?.title || '?') + (l.page ? `, p.${l.page}` : '');
};

/** citations by place: `cardId|` for the whole card, `cardId|rowId` for an entry (one whose entry is gone counts for the card) */
export function citesByPlace(links: CardLink[], cards: Map<string, Card>) {
  const m = new Map<string, CardLink[]>();
  for (const l of [...links].sort((a, b) => a.createdAt - b.createdAt)) {
    const c = cards.get(l.to);
    if (!l.inside || !c || !cards.has(l.from)) continue;
    const k = l.to + '|' + (l.toRow && c.rows.some((r) => r.id === l.toRow) ? l.toRow : '');
    m.set(k, [...(m.get(k) ?? []), l]);
  }
  return m;
}

export function layoutTags(items: { l: CardLink; text: string }[], width: number, maxLines: number): TagLayout {
  const tags: TagLayout['tags'] = [];
  let x = 0, line = 0;
  for (const it of items) {
    const w = Math.min(width, tagW(it.text));
    if (x && x + w > width) (line++, (x = 0));
    if (line >= maxLines) break;
    tags.push({ ...it, x, line, w });
    x += w + GAP;
  }
  if (tags.length === items.length) return { tags, lines: tags.length ? line + 1 : 0 };
  // the rest is counted in a last "+n" tag: make room for it on the last line
  const mw = 26;
  let last = tags[tags.length - 1];
  while (last.x > 0 && last.x + last.w + GAP + mw > width) (tags.pop(), (last = tags[tags.length - 1]));
  if (last.x + last.w + GAP + mw > width) last.w = width - GAP - mw - last.x;
  return { tags, more: { n: items.length - tags.length, x: last.x + last.w + GAP, line: last.line, w: mw }, lines: last.line + 1 };
}

/** an entry's tags: right after its text when both fit on the line, else on a line of their own below it */
export function layoutRow(text: string, items: { l: CardLink; text: string }[], width: number): TagLayout {
  const one = layoutTags(items, 1e6, 1);
  const end = one.tags[one.tags.length - 1];
  if (textWidth(text, 12) + 6 + end.x + end.w <= width) return { ...one, inline: true };
  return layoutTags(items, width, 1);
}
