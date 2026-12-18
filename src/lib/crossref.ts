import type { Paper } from '../db';
import { crossrefType } from './citation';

/** Look up metadata for a DOI from the public CrossRef API */
export async function lookupDOI(doi: string): Promise<Partial<Paper> | null> {
  const clean = doi.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, '');
  const res = await fetch(`https://api.crossref.org/works/${encodeURIComponent(clean)}`);
  if (!res.ok) return null;
  const json = await res.json();
  const w = json.message;
  if (!w) return null;
  const year =
    w.issued?.['date-parts']?.[0]?.[0] ?? w.published?.['date-parts']?.[0]?.[0] ?? w['published-print']?.['date-parts']?.[0]?.[0];
  return {
    title: Array.isArray(w.title) ? w.title[0] : w.title,
    authors: (w.author ?? []).map((a: { family?: string; given?: string; name?: string }) =>
      a.family ? (a.given ? `${a.family}, ${a.given}` : a.family) : a.name ?? '',
    ),
    year: year ? Number(year) : undefined,
    journal: Array.isArray(w['container-title']) ? w['container-title'][0] : w['container-title'],
    volume: w.volume,
    issue: w.issue,
    pages: w.page,
    doi: w.DOI ?? clean,
    url: w.URL,
    abstract: w.abstract ? String(w.abstract).replace(/<[^>]+>/g, '').trim() : undefined,
    keywords: w.subject ?? [],
    type: crossrefType(w.type),
  };
}

export const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

export function titleSimilarity(a: string, b: string) {
  const A = new Set(norm(a).split(' ').filter((w) => w.length > 1));
  const B = new Set(norm(b).split(' ').filter((w) => w.length > 1));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  A.forEach((w) => B.has(w) && inter++);
  return inter / Math.max(A.size, B.size);
}

/** Find a paper on CrossRef by its title (and first author); returns the DOI only when the match is convincing */
export async function searchByTitle(title: string, firstAuthor?: string): Promise<string | null> {
  if (!title || title.length < 12) return null;
  const q = new URLSearchParams({ 'query.bibliographic': title, rows: '5', select: 'DOI,title,author' });
  if (firstAuthor) q.set('query.author', firstAuthor.split(',')[0]);
  const res = await fetch(`https://api.crossref.org/works?${q}`);
  if (!res.ok) return null;
  const items = ((await res.json()).message?.items ?? []) as { DOI: string; title?: string[] }[];
  let best: { doi: string; s: number } | null = null;
  for (const it of items) {
    const s = titleSimilarity(title, it.title?.[0] ?? '');
    if (!best || s > best.s) best = { doi: it.DOI, s };
  }
  return best && best.s >= 0.8 ? best.doi : null;
}

/**
 * Fill in bibliographic data: by DOI when there is one, otherwise by searching the title.
 * Values found online replace guesses; empty values never overwrite.
 */
export async function resolveMetadata(meta: Partial<Paper>): Promise<Partial<Paper> | null> {
  let doi = meta.doi;
  if (!doi && meta.title) doi = (await searchByTitle(meta.title, meta.authors?.[0])) ?? undefined;
  if (!doi) return null;
  const cr = await lookupDOI(doi);
  if (!cr) return null;
  const out = Object.fromEntries(Object.entries(cr).filter(([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && !v.length))) as Partial<Paper>;
  if (meta.type) delete out.type; // a type chosen by hand (or imported) stays
  return out;
}
