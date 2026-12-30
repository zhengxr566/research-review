/**
 * Notes with simple formatting. A note stays one string: formatted parts stand between the tags <b> <i> <u> <s> <mark>,
 * everything else is plain text with line breaks, so notes written before formatting existed read the same.
 */
export type Mark = 'b' | 'i' | 'u' | 's' | 'mark';
export const MARKS: Mark[] = ['b', 'i', 'u', 's', 'mark'];
export type Run = { text: string } & Partial<Record<Mark, boolean>>;

const TAG = /<(\/?)(b|i|u|s|mark)>/g;
const same = (a: Run, b: Run) => MARKS.every((m) => !!a[m] === !!b[m]);
const join = (runs: Run[]) => {
  const out: Run[] = [];
  for (const r of runs) {
    const last = out[out.length - 1];
    if (!r.text) continue;
    if (last && same(last, r)) last.text += r.text;
    else out.push({ ...r });
  }
  return out;
};

export function parseRich(s: string): Run[] {
  const out: Run[] = [];
  const on: Partial<Record<Mark, boolean>> = {};
  let at = 0;
  const text = (v: string) => v && out.push({ ...on, text: v.replace(/&lt;(\/?(?:b|i|u|s|mark)>)/g, '<$1') });
  for (const m of s.matchAll(TAG)) {
    text(s.slice(at, m.index));
    on[m[2] as Mark] = !m[1];
    at = m.index! + m[0].length;
  }
  text(s.slice(at));
  return join(out);
}

/** a tag typed as text is kept as text */
const guard = (s: string) => s.replace(/<(\/?(?:b|i|u|s|mark)>)/g, '&lt;$1');
export const writeRich = (runs: Run[]) =>
  join(runs).map((r) => {
    const ms = MARKS.filter((m) => r[m]);
    return ms.map((m) => `<${m}>`).join('') + guard(r.text) + [...ms].reverse().map((m) => `</${m}>`).join('');
  }).join('');

export const plainText = (s: string) => parseRich(s).map((r) => r.text).join('');

/** for Markdown: ** * ~~, and HTML tags for what Markdown has no sign for; the signs hug the words, line by line */
export const richMarkdown = (s: string) =>
  parseRich(s).map((r) => {
    if (!MARKS.some((m) => r[m])) return r.text;
    const a = (r.b ? '**' : '') + (r.i ? '*' : '') + (r.s ? '~~' : '');
    const open = (r.u ? '<u>' : '') + (r.mark ? '<mark>' : '') + a;
    const close = [...a.matchAll(/\*\*|\*|~~/g)].map((x) => x[0]).reverse().join('') + (r.mark ? '</mark>' : '') + (r.u ? '</u>' : '');
    return r.text.split('\n').map((ln) => ln.replace(/^(\s*)(.*?)(\s*)$/, (_, p, w, q) => (w ? p + open + w + close + q : p + q))).join('\n');
  }).join('');

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const HILITE = '#fdeea0';
/** what the editor starts from */
export const richHtml = (s: string) =>
  parseRich(s).map((r) => {
    const ms = MARKS.filter((m) => r[m]);
    const tag = (m: Mark, end: boolean) => (m === 'mark' ? (end ? '</span>' : `<span style="background-color: ${HILITE}">`) : `<${end ? '/' : ''}${m}>`);
    return ms.map((m) => tag(m, false)).join('') + esc(r.text).replace(/\n/g, '<br>') + [...ms].reverse().map((m) => tag(m, true)).join('');
  }).join('');

/** what the editor holds, back as a note */
export function readRich(root: HTMLElement): string {
  const runs: Run[] = [];
  let text = '';
  const put = (v: string, st: Partial<Record<Mark, boolean>>) => (runs.push({ ...st, text: v }), (text += v));
  const walk = (n: Node, st: Partial<Record<Mark, boolean>>) => {
    if (n.nodeType === 3) return void put((n.nodeValue ?? '').replace(/\u00a0/g, ' '), st);
    if (!(n instanceof HTMLElement)) return;
    if (n.tagName === 'BR') return void put('\n', {});
    const s = { ...st };
    if (/^(B|STRONG)$/.test(n.tagName)) s.b = true;
    if (/^(I|EM)$/.test(n.tagName)) s.i = true;
    if (n.tagName === 'U') s.u = true;
    if (/^(S|STRIKE|DEL)$/.test(n.tagName)) s.s = true;
    if (n.tagName === 'MARK') s.mark = true;
    const c = n.style;
    if (c.fontWeight) s.b = c.fontWeight === 'bold' || +c.fontWeight >= 600;
    if (c.fontStyle) s.i = c.fontStyle === 'italic';
    if (/underline/.test(c.textDecoration)) s.u = true;
    if (/line-through/.test(c.textDecoration)) s.s = true;
    if (c.backgroundColor) s.mark = !/^(transparent|rgba\(0, 0, 0, 0\)|initial|inherit|unset)$/.test(c.backgroundColor);
    const block = /^(DIV|P|LI)$/.test(n.tagName);
    if (block && text && !text.endsWith('\n')) put('\n', {});
    n.childNodes.forEach((x) => walk(x, s));
    if (block && n.nextSibling && !text.endsWith('\n')) put('\n', {});
  };
  root.childNodes.forEach((x) => walk(x, {}));
  // the browser keeps an extra line break at the end
  const all = join(runs);
  while (all.length) {
    const last = all[all.length - 1];
    last.text = last.text.replace(/\s+$/, '');
    if (last.text) break;
    all.pop();
  }
  return writeRich(all);
}
