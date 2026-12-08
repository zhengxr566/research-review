import type { Paper } from '../db';
import { t } from '../i18n';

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
  parts.push(`${p.title}.`);
  if (p.journal) {
    let j = p.journal;
    if (p.volume) j += `, ${p.volume}`;
    if (p.issue) j += `(${p.issue})`;
    if (p.pages) j += `, ${p.pages}`;
    parts.push(j + '.');
  }
  if (p.doi) parts.push(`https://doi.org/${p.doi}`);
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

export function toBibTeX(p: Paper): string {
  const f: [string, string | undefined][] = [
    ['title', p.title],
    ['author', p.authors.join(' and ')],
    ['year', p.year?.toString()],
    ['journal', p.journal],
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
  return `@${p.type || 'article'}{${p.citeKey},\n${body}\n}`;
}

export function toRIS(p: Paper): string {
  const lines = ['TY  - JOUR'];
  lines.push(`TI  - ${p.title}`);
  p.authors.forEach((a) => lines.push(`AU  - ${a}`));
  if (p.year) lines.push(`PY  - ${p.year}`);
  if (p.journal) lines.push(`JO  - ${p.journal}`);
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
      journal: fields.journal || fields.booktitle,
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
