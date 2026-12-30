/**
 * Draws a region of the card whiteboard onto a canvas, on a pure white background, at high resolution.
 * It works from the board's own geometry (the same numbers the board renders with), not from a screenshot,
 * so text and lines stay sharp at any scale.
 */
import type { TagLayout } from './cites';
import { HILITE, parseRich, type Run } from './rich';
import type { Card, CardLink } from '../db';

type Pt = { x: number; y: number };
export type ImgBox = { x: number; y: number; w: number; h: number; card: Card; bullets: CardLink[]; head: number; noteLines?: number; clip?: boolean; imgH?: number; cites?: TagLayout; rowCites?: Map<string, TagLayout>; rowLines?: Map<string, string[]>; bulletLines: string[][] };
export type ImgRoute = { l: CardLink; pts: Pt[]; st: { c: string; w: number; dash?: string; m: string }; mid: Pt };
export type ImgFrame = { x: number; y: number; w: number; h: number; text?: string; color?: string; highlight?: boolean };
export type ImgInput = {
  region: { x: number; y: number; w: number; h: number };
  boxes: ImgBox[];
  routes: ImgRoute[];
  frames: ImgFrame[];
  color: (c: Card) => string;
  kindName: (kind: string) => string;
  paperTitle: (card: Card) => string | undefined;
  marker: (m: string) => [string, number];
  geo: { HEAD: number; ROW: number; BULLET: number; INFO: number; NOTE_LINE: number; CITE_H: number; LINE: number };
  images?: Map<string, HTMLImageElement>; // card pictures, already loaded
};

const FONT = "'Inter Variable', 'Segoe UI', -apple-system, Meiryo, 'Meiryo UI', 'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', sans-serif";
const font = (px: number, weight = 400) => `${weight} ${px}px ${FONT}`;

/** colour a share of the way from white to hex (like CSS color-mix with #fff) */
const mix = (hex: string, pct: number) => {
  const h = hex.replace('#', '');
  const n = h.length === 3 ? h.split('').map((c) => parseInt(c + c, 16)) : [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [r, g, b] = n.map((v) => Math.round(255 + (v - 255) * pct));
  return `rgb(${r},${g},${b})`;
};

/** the text cut to fit maxW, with an ellipsis */
const fit = (ctx: CanvasRenderingContext2D, text: string, maxW: number) => {
  if (ctx.measureText(text).width <= maxW) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, m) + '…').width <= maxW) lo = m;
    else hi = m - 1;
  }
  return text.slice(0, lo) + '…';
};

/** wrap text into at most maxLines lines of width maxW (character by character, so it works for CJK) */
const wrap = (ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number) => {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const ch of para) {
      if (ctx.measureText(line + ch).width > maxW && line) (out.push(line), (line = ch));
      else line += ch;
    }
    out.push(line);
  }
  if (out.length > maxLines) {
    const cut = out.slice(0, maxLines);
    cut[maxLines - 1] = fit(ctx, cut[maxLines - 1] + '…', maxW);
    return cut;
  }
  return out;
};

/** a formatted note, wrapped like `wrap` and drawn with its bold, underlined… parts */
const drawRich = (ctx: CanvasRenderingContext2D, note: string, x0: number, y0: number, maxW: number, lineH: number, maxLines: number) => {
  const face = (r: Run) => (r.i ? 'italic ' : '') + font(12, r.b ? 700 : 400);
  const lines: { r: Run; text: string; x: number; w: number }[][] = [[]];
  let x = 0;
  const next = () => (lines.push([]), (x = 0));
  for (const r of parseRich(note)) {
    ctx.font = face(r);
    let part: { r: Run; text: string; x: number; w: number } | null = null;
    for (const ch of r.text) {
      if (ch === '\n') { next(), (part = null); continue; }
      let w = part ? ctx.measureText(part.text + ch).width : ctx.measureText(ch).width;
      if ((part ? part.x : x) + w > maxW && x > 0) (next(), (part = null), (w = ctx.measureText(ch).width));
      if (!part) lines[lines.length - 1].push((part = { r, text: '', x, w: 0 }));
      part.text += ch, (part.w = w), (x = part.x + w);
    }
  }
  if (lines.length > maxLines) {
    const last = lines[maxLines - 1], p = last[last.length - 1];
    if (p) ctx.font = face(p.r), (p.text = fit(ctx, p.text + '…', maxW - p.x)), (p.w = ctx.measureText(p.text).width);
  }
  const ink = ctx.fillStyle;
  lines.slice(0, maxLines).forEach((ln, i) => {
    const y = y0 + i * lineH;
    for (const p of ln) {
      if (p.r.mark) (ctx.fillStyle = HILITE), ctx.fillRect(x0 + p.x, y - 7.5, p.w, 15), (ctx.fillStyle = ink);
      ctx.font = face(p.r);
      ctx.fillText(p.text, x0 + p.x, y);
      if (p.r.u) ctx.fillRect(x0 + p.x, y + 6, p.w, 1);
      if (p.r.s) ctx.fillRect(x0 + p.x, y, p.w, 1);
    }
  });
};

const roundRect = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
};

const arrowHead = (ctx: CanvasRenderingContext2D, tip: Pt, from: Pt, size: number, color: string) => {
  const a = Math.atan2(tip.y - from.y, tip.x - from.x);
  ctx.save();
  ctx.translate(tip.x, tip.y);
  ctx.rotate(a);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-size, -size / 2);
  ctx.lineTo(-size, size / 2);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
};

/** citation tags, at the places they have on the board */
const drawTags = (ctx: CanvasRenderingContext2D, lay: TagLayout, x0: number, y0: number, lineH: number) => {
  const tag = (x: number, line: number, w: number, text: string, red?: boolean) => {
    const c = red ? '#a9473f' : '#2e7566';
    roundRect(ctx, x0 + x, y0 + line * lineH + 1, w, 16, 3);
    ctx.fillStyle = mix(c, 0.14);
    ctx.fill();
    ctx.fillStyle = c;
    ctx.fillText(fit(ctx, text, w - 10), x0 + x + 6, y0 + line * lineH + 9.5);
  };
  ctx.font = font(10.5);
  for (const g of lay.tags) tag(g.x, g.line, g.w, g.text, g.l.tone === 'refutes');
  if (lay.more) tag(lay.more.x, lay.more.line, lay.more.w, '+' + lay.more.n);
};

export function drawBoardImage(inp: ImgInput, scale: number) {
  const { region: R, geo } = inp;
  const cv = document.createElement('canvas');
  cv.width = Math.round(R.w * scale);
  cv.height = Math.round(R.h * scale);
  const ctx = cv.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.scale(scale, scale);
  ctx.translate(-R.x, -R.y);
  ctx.textBaseline = 'middle';
  const inView = (b: { x: number; y: number; w: number; h: number }) => b.x < R.x + R.w && b.x + b.w > R.x && b.y < R.y + R.h && b.y + b.h > R.y;

  // frames (annotation boxes) underneath everything
  for (const f of inp.frames) {
    if (!inView(f)) continue;
    const fc = f.color ?? '#8a847a';
    roundRect(ctx, f.x, f.y, f.w, f.h, 12);
    ctx.fillStyle = f.highlight ? mix(fc, 0.2) : f.color ? mix(fc, 0.08) : 'rgba(240,237,231,.5)';
    ctx.fill();
    if (!f.highlight) ctx.setLineDash([4, 3]);
    ctx.strokeStyle = f.highlight ? fc : f.color ? mix(fc, 0.6) : '#c9c3b8';
    ctx.lineWidth = f.highlight ? 2 : 1;
    ctx.stroke();
    ctx.setLineDash([]);
    if (f.text) {
      ctx.font = font(12.5, 700);
      ctx.fillStyle = f.color || f.highlight ? fc : '#57534c';
      ctx.fillText(fit(ctx, f.text, f.w - 20), f.x + 10, f.y + 16);
    }
  }

  // lines
  for (const { l, pts, st } of inp.routes) {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.strokeStyle = st.c;
    ctx.lineWidth = st.w;
    ctx.lineJoin = 'miter';
    ctx.setLineDash(st.dash ? st.dash.split(/\s+/).map(Number) : []);
    ctx.stroke();
    ctx.setLineDash([]);
    const [mc, ms] = inp.marker(st.m);
    const end = l.arrow !== 'back' && l.arrow !== 'none', start = l.arrow === 'back' || l.arrow === 'both';
    const n = pts.length;
    const prev = (i: number, step: number) => {
      // the nearest point that is not on top of pts[i]
      for (let j = i + step; j >= 0 && j < n; j += step) if (pts[j].x !== pts[i].x || pts[j].y !== pts[i].y) return pts[j];
      return pts[i];
    };
    if (end) arrowHead(ctx, pts[n - 1], prev(n - 1, -1), ms, mc);
    if (start) arrowHead(ctx, pts[0], prev(0, 1), ms, mc);
  }

  // cards
  for (const b of inp.boxes) {
    if (!inView(b)) continue;
    const c = b.card;
    const tc = inp.color(c);
    const outlined = c.kind === 'card';
    ctx.save();
    roundRect(ctx, b.x, b.y, b.w, b.h, 2);
    ctx.fillStyle = outlined ? '#ffffff' : mix(tc, 0.09);
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = outlined ? tc : mix(tc, 0.55);
    ctx.stroke();
    ctx.clip(); // long content stays inside the card
    const px = b.x + 7, inner = b.w - 14;
    // a topic shown as its title alone: left-aligned, centred top to bottom, wrapped
    if (c.kind === 'topic' && c.titleOnly) {
      ctx.font = font(15, 700);
      ctx.fillStyle = '#1d1c1a';
      const lines = wrap(ctx, c.title || inp.kindName(c.kind), inner, 4);
      lines.forEach((ln, i) => ctx.fillText(ln, px, b.y + b.h / 2 + (i - (lines.length - 1) / 2) * 22));
      ctx.restore();
      continue;
    }
    // title (unless the card is shown without one)
    if (!c.noTitle) {
      ctx.font = font(c.kind === 'topic' ? 15 : c.kind === 'note' ? 14 : 14.5, 700);
      ctx.fillStyle = '#1d1c1a';
      ctx.fillText(fit(ctx, c.title || inp.kindName(c.kind), inner), px, b.y + 20);
      ctx.fillStyle = mix(tc, 0.22);
      ctx.fillRect(px, b.y + geo.HEAD - 1, inner, 1);
    }
    let y = b.y + b.head;
    // source: the paper
    if (c.kind === 'source' && c.paperId) {
      ctx.font = font(11);
      ctx.fillStyle = '#57534c';
      wrap(ctx, inp.paperTitle(c) ?? '', inner, 2).forEach((ln, i) => ctx.fillText(ln, px, y + 9 + i * 15));
      y += geo.INFO;
    }
    // topic: its note, above the list
    if ((c.kind === 'topic' || (c.asText && !c.asImage)) && b.noteLines) {
      ctx.font = font(12);
      ctx.fillStyle = '#3b3934';
      drawRich(ctx, c.note.trim(), px + 4, y + 6 + geo.NOTE_LINE / 2, inner - 8, geo.NOTE_LINE, b.noteLines);
      y += b.noteLines * geo.NOTE_LINE + 12;
    }
    // citations of the whole card
    if (b.cites) {
      drawTags(ctx, b.cites, px + 4, y + 3, geo.CITE_H);
      y += b.cites.lines * geo.CITE_H + 6;
    }
    // topic: the cards listed in it
    if (b.bullets.length) {
      y += 10;
      ctx.font = font(11.5);
      for (const lines of b.bulletLines) {
        ctx.fillStyle = tc;
        ctx.fillRect(px + 4, y + geo.BULLET / 2, 4, 1);
        ctx.fillStyle = '#3b3934';
        lines.forEach((ln, i) => ctx.fillText(ln, px + 14, y + geo.BULLET / 2 + i * geo.LINE));
        y += geo.BULLET + (lines.length - 1) * geo.LINE;
      }
      y += 10;
    }
    // a picture card: its picture, fitted into the box it has on the board
    if (c.asImage && c.kind !== 'topic') {
      const im = c.image ? inp.images?.get(c.image.id) : undefined;
      const bw = b.w - 32, bh = b.imgH ?? 72;
      if (im && im.naturalWidth) {
        const k = Math.min(bw / im.naturalWidth, bh / im.naturalHeight);
        const dw = im.naturalWidth * k, dh = im.naturalHeight * k;
        ctx.drawImage(im, b.x + 16 + (bw - dw) / 2, y + 4 + (bh - dh) / 2, dw, dh);
      }
      y += bh + 8;
    }
    // entries
    if (c.kind !== 'topic' && !c.asText && !c.asImage) {
      for (const r of c.rows) {
        const cy = y + geo.ROW / 2;
        ctx.fillStyle = tc;
        ctx.fillRect(px + 4, cy, 4, 1);
        const lines = b.rowLines?.get(r.id) ?? [r.text];
        const more = (lines.length - 1) * geo.LINE;
        const lay = b.rowCites?.get(r.id);
        if (lay?.inline) {
          ctx.font = font(12);
          drawTags(ctx, lay, px + 14 + ctx.measureText(r.text).width + 6, y + 3, geo.CITE_H);
        } else if (lay) drawTags(ctx, lay, px + 14, y + more + geo.ROW - 2, geo.CITE_H);
        else if (r.page) {
          ctx.font = font(10.5);
          ctx.fillStyle = '#aaa59c';
          const pg = 'p.' + r.page;
          const w = ctx.measureText(pg).width;
          ctx.fillText(pg, b.x + b.w - 10 - w, cy);
        }
        ctx.font = font(12);
        ctx.fillStyle = '#3b3934';
        lines.forEach((ln, i) => ctx.fillText(ln, px + 14, cy + i * geo.LINE));
        y += geo.ROW + more + (lay && !lay.inline ? geo.CITE_H : 0);
      }
    }
    ctx.restore();
  }

  // line labels on top
  ctx.font = font(11);
  for (const { l, mid } of inp.routes) {
    if (!l.label) continue;
    const w = ctx.measureText(l.label).width + 16;
    roundRect(ctx, mid.x - w / 2, mid.y - 9, w, 18, 9);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#e2ded6';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#57534c';
    ctx.fillText(l.label, mid.x - w / 2 + 8, mid.y);
  }
  return cv;
}

/** the largest scale up to `want` that keeps the image within what browsers can hold */
export const safeScale = (w: number, h: number, want = 3) => Math.max(0.5, Math.min(want, 16000 / Math.max(w, h), Math.sqrt(120e6 / Math.max(1, w * h))));
