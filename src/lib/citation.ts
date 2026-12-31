import type { Paper } from '../db';
import { t } from '../i18n';

// ---------- kinds of item: journal article, book, web page, ... ----------
export const PAPER_TYPES = ['article', 'inproceedings', 'book', 'incollection', 'thesis', 'report', 'online', 'misc'] as const;
export type PaperType = (typeof PAPER_TYPES)[number];
const TYPE_ALIAS: Record<string, PaperType> = {
  'journal-article': 'article', phdthesis: 'thesis', mastersthesis: 'thesis', dissertation: 'thesis',
  techreport: 'report', conference: 'inproceedings', proceedings: 'inproceedings', 'proceedings-article': 'inproceedings',
  inbook: 'incollection', 'book-chapter': 'incollection', 'book-section': 'incollection', 'edited-book': 'book', monograph: 'book',
  webpage: 'online', electronic: 'online', www: 'online', 'posted-content': 'misc', unpublished: 'misc',
};
/** the kind of an item (a missing or unknown type counts as a journal article / other) */
export function paperType(p: Pick<Paper, 'type'>): PaperType {
  const k = (p.type ?? '').toLowerCase();
  if (!k) return 'article';
  return (PAPER_TYPES as readonly string[]).includes(k) ? (k as PaperType) : TYPE_ALIAS[k] ?? 'misc';
}
export const typeLabel = (k: PaperType) =>
  ({ article: t('期刊论文'), inproceedings: t('会议论文'), book: t('书籍'), incollection: t('书籍章节'), thesis: t('学位论文'), report: t('报告'), online: t('网页'), misc: t('其他') })[k];
/** what the "journal" field holds for each kind */
export const venueLabel = (k: PaperType) =>
  ({ article: t('期刊 / 出版物'), inproceedings: t('会议名称'), book: t('出版社'), incollection: t('所在书名'), thesis: t('学校'), report: t('发布机构'), online: t('网站名称'), misc: t('出处') })[k];
/** CrossRef's work types → ours */
export const crossrefType = (s?: string): PaperType | undefined => (s ? TYPE_ALIAS[s] ?? ((PAPER_TYPES as readonly string[]).includes(s) ? (s as PaperType) : undefined) : undefined);

export function lastName(author: string): string {
  if (author.includes(',')) return author.split(',')[0].trim();
  const parts = author.trim().split(/\s+/);
  return parts[parts.length - 1] || author;
}

function initials(author: string): string {
  let first = '';
  if (author.includes(',')) first = author.split(',').slice(1).join(' ').trim();
  else first = author.trim().split(/\s+/).slice(0, -1).join(' ');
  return first
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((p) => p[0].toUpperCase() + '.')
    .join(' ');
}

export function authorShort(p: Paper): string {
  const a = p.authors;
  if (!a.length) return t('佚名');
  if (a.length === 1) return lastName(a[0]);
  if (a.length === 2) return `${lastName(a[0])} & ${lastName(a[1])}`;
  return `${lastName(a[0])} et al.`;
}

/** (Smith et al., 2020) */
export function inTextCitation(p: Paper): string {
  return `${authorShort(p)}, ${p.year ?? 'n.d.'}`;
}

/** APA-like reference string (plain text) */
export function apaReference(p: Paper): string {
  const authors = p.authors.map((a) => {
    const i = initials(a);
    return i ? `${lastName(a)}, ${i}` : lastName(a);
  });
  let au = '';
  if (authors.length === 1) au = authors[0];
  else if (authors.length > 1) au = authors.slice(0, -1).join(', ') + ', & ' + authors[authors.length - 1];
  const parts: string[] = [];
  parts.push(`${au || t('佚名')} (${p.year ?? 'n.d.'}).`);
  const k = paperType(p);
  const pp = p.pages ? `pp. ${p.pages}` : '';
  if (k === 'book') parts.push(`${p.title}.`, ...(p.journal ? [p.journal + '.'] : []));
  else if (k === 'incollection' || k === 'inproceedings') parts.push(`${p.title}.`, ...(p.journal ? [`In ${p.journal}${pp ? ` (${pp})` : ''}.`] : []));
  else if (k === 'thesis') parts.push(`${p.title} [${t('学位论文')}${p.journal ? ', ' + p.journal : ''}].`);
  else if (k === 'report' || k === 'online' || k === 'misc') parts.push(`${p.title}.`, ...(p.journal ? [p.journal + '.'] : []));
  else {
    parts.push(`${p.title}.`);
    if (p.journal) {
      let j = p.journal;
      if (p.volume) j += `, ${p.volume}`;
      if (p.issue) j += `(${p.issue})`;
      if (p.pages) j += `, ${p.pages}`;
      parts.push(j + '.');
    }
  }
  if (p.doi) parts.push(`https://doi.org/${p.doi}`);
  else if ((k === 'online' || k === 'misc' || k === 'report') && p.url) parts.push(p.url);
  return parts.join(' ');
}

export function makeCiteKey(p: Pick<Paper, 'authors' | 'year' | 'title'>, existing: Set<string>): string {
  const ln = p.authors.length ? lastName(p.authors[0]) : (p.title.split(/\s+/)[0] || 'paper');
  const base = (ln.normalize('NFKD').replace(/[^\w一-鿿぀-ヿ]/g, '') || 'paper') + (p.year ?? '');
  let key = base;
  let i = 0;
  while (existing.has(key)) {
    key = base + String.fromCharCode(97 + i);
    i++;
  }
  return key;
}

/** whether the key is the one made from author and year (perhaps with a letter behind it), not one of the user's own */
export function isAutoKey(p: Paper): boolean {
  const base = makeCiteKey(p, new Set());
  return !p.keyOwn && p.citeKey.startsWith(base) && /^[a-z]?$/.test(p.citeKey.slice(base.length));
}
/** [@old] → [@new] in a text, also among several: [@a; @old, p. 3] */
export function renameCite(md: string, from: string, to: string): string {
  const one = new RegExp('(^\\[|;\\s*)@' + from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=[\\s,;\\]])', 'g');
  return md.replace(/\[@[^[\]]*\]/g, (g) => g.replace(one, (_, before: string) => before + '@' + to));
}

export function toBibTeX(p: Paper): string {
  const f: [string, string | undefined][] = [
    ['title', p.title],
    ['author', p.authors.join(' and ')],
    ['year', p.year?.toString()],
    [({ article: 'journal', inproceedings: 'booktitle', incollection: 'booktitle', book: 'publisher', thesis: 'school', report: 'institution', online: 'howpublished', misc: 'howpublished' } as const)[paperType(p)], p.journal],
    ['volume', p.volume],
    ['number', p.issue],
    ['pages', p.pages],
    ['doi', p.doi],
    ['url', p.url],
    ['abstract', p.abstract],
    ['keywords', p.keywords.join(', ') || undefined],
  ];
  const body = f
    .filter(([, v]) => v)
    .map(([k, v]) => `  ${k} = {${v}}`)
    .join(',\n');
  const entry = ({ thesis: 'phdthesis', report: 'techreport', online: 'misc' } as Record<string, string>)[paperType(p)] ?? paperType(p);
  return `@${entry}{${p.citeKey},\n${body}\n}`;
}

export function toRIS(p: Paper): string {
  const k = paperType(p);
  const lines = ['TY  - ' + { article: 'JOUR', inproceedings: 'CONF', book: 'BOOK', incollection: 'CHAP', thesis: 'THES', report: 'RPRT', online: 'ELEC', misc: 'GEN' }[k]];
  lines.push(`TI  - ${p.title}`);
  p.authors.forEach((a) => lines.push(`AU  - ${a}`));
  if (p.year) lines.push(`PY  - ${p.year}`);
  if (p.journal) lines.push(`${{ article: 'JO', inproceedings: 'T2', incollection: 'T2', book: 'PB', thesis: 'PB', report: 'PB', online: 'T2', misc: 'T2' }[k]}  - ${p.journal}`);
  if (p.url) lines.push(`UR  - ${p.url}`);
  if (p.volume) lines.push(`VL  - ${p.volume}`);
  if (p.issue) lines.push(`IS  - ${p.issue}`);
  if (p.pages) lines.push(`SP  - ${p.pages}`);
  if (p.doi) lines.push(`DO  - ${p.doi}`);
  if (p.abstract) lines.push(`AB  - ${p.abstract}`);
  p.keywords.forEach((k) => lines.push(`KW  - ${k}`));
  lines.push('ER  - ');
  return lines.join('\n');
}

/** Minimal BibTeX parser for importing references */
export function parseBibTeX(src: string): Partial<Paper>[] {
  const out: Partial<Paper>[] = [];
  const entryRe = /@(\w+)\s*\{\s*([^,]*),/g;
  let m: RegExpExecArray | null;
  while ((m = entryRe.exec(src))) {
    const type = m[1].toLowerCase();
    if (type === 'comment' || type === 'string' || type === 'preamble') continue;
    // find the matching closing brace
    let depth = 1;
    let i = entryRe.lastIndex;
    const start = i;
    while (i < src.length && depth > 0) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') depth--;
      i++;
    }
    const body = src.slice(start, i - 1);
    entryRe.lastIndex = i;
    const fields: Record<string, string> = {};
    const fieldRe = /(\w+)\s*=\s*/g;
    let fm: RegExpExecArray | null;
    while ((fm = fieldRe.exec(body))) {
      const name = fm[1].toLowerCase();
      let j = fieldRe.lastIndex;
      let val = '';
      if (body[j] === '{') {
        let d = 1;
        j++;
        const s = j;
        while (j < body.length && d > 0) {
          if (body[j] === '{') d++;
          else if (body[j] === '}') d--;
          j++;
        }
        val = body.slice(s, j - 1);
      } else if (body[j] === '"') {
        j++;
        const s = j;
        while (j < body.length && body[j] !== '"') j++;
        val = body.slice(s, j);
        j++;
      } else {
        const s = j;
        while (j < body.length && body[j] !== ',') j++;
        val = body.slice(s, j).trim();
      }
      fieldRe.lastIndex = j;
      fields[name] = val.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
    }
    out.push({
      type,
      citeKey: m[2].trim(),
      title: fields.title || t('(无标题)'),
      authors: fields.author ? fields.author.split(/\s+and\s+/i).map((s) => s.trim()) : [],
      year: fields.year ? parseInt(fields.year) || undefined : undefined,
      journal: fields.journal || fields.booktitle || fields.publisher || fields.school || fields.institution || (fields.howpublished && !/\\url|^https?:/i.test(fields.howpublished) ? fields.howpublished : undefined),
      volume: fields.volume,
      issue: fields.number,
      pages: fields.pages,
      doi: fields.doi,
      url: fields.url,
      abstract: fields.abstract,
      keywords: fields.keywords ? fields.keywords.split(/[,;]/).map((s) => s.trim()).filter(Boolean) : [],
    });
  }
  return out;
}
