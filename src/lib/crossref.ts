import type { Paper } from '../db';
import { crossrefType } from './citation';

/** arXiv identifiers: new style 2301.12345 and old style hep-th/9901001 */
const ARXIV_ID = String.raw`(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})`;
/** The DOI arXiv gives every paper (registered with DataCite) */
export const arxivDoi = (id: string) => '10.48550/arXiv.' + id;

/**
 * Tidy a DOI as typed or pasted: drops a doi.org link or "doi:" in front, and turns an arXiv
 * number or link (arXiv:2301.12345v2, arxiv.org/abs/2301.12345) into arXiv's DOI.
 */
export function normalizeDoi(s: string): string {
  const v = s.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '');
  const m =
    v.match(new RegExp(String.raw`arxiv\.org\/(?:abs|pdf)\/${ARXIV_ID}(?:v\d+)?(?:\.pdf)?\/?$`, 'i')) ??
    v.match(new RegExp(String.raw`^arxiv:\s*${ARXIV_ID}(?:v\d+)?$`, 'i')) ??
    v.match(/^(\d{4}\.\d{4,5})(?:v\d+)?$/) ??
    v.match(/^10\.48550\/arxiv\.(.+?)(?:v\d+)?$/i);
  return m ? arxivDoi(m[1]) : v;
}
/** An arXiv number printed in a paper (the stamp down the side of the first page) */
export function findArxivId(text: string): string | null {
  const m = text.match(new RegExp(String.raw`arXiv:\s*${ARXIV_ID}(?:v\d+)?`, 'i'));
  return m ? m[1] : null;
}

/**
 * Look up metadata for a DOI: CrossRef first; DOIs it doesn't hold (arXiv, Zenodo, many data sets
 * and university repositories are registered with DataCite) are then looked up on DataCite.
 */
export async function lookupDOI(doi: string): Promise<Partial<Paper> | null> {
  const clean = normalizeDoi(doi);
  if (!clean) return null;
  const res = /^10\.48550\//.test(clean) ? null : await fetch(`https://api.crossref.org/works/${encodeURIComponent(clean)}`).catch(() => null);
  if (!res?.ok) return lookupDataCite(clean);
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

async function lookupDataCite(doi: string): Promise<Partial<Paper> | null> {
  const res = await fetch(`https://api.datacite.org/dois/${encodeURIComponent(doi)}`).catch(() => null);
  if (!res?.ok) return null;
  const a = (await res.json())?.data?.attributes;
  if (!a) return null;
  type Creator = { familyName?: string; givenName?: string; name?: string };
  const arxiv = /^10\.48550\/arxiv\./i.test(doi);
  const general = String(a.types?.resourceTypeGeneral ?? '').toLowerCase();
  const abs = (a.descriptions ?? []).find((d: { descriptionType?: string }) => d.descriptionType === 'Abstract')?.description;
  const year = a.publicationYear ?? a.dates?.find((d: { dateType?: string }) => d.dateType === 'Issued')?.date?.slice(0, 4);
  return {
    title: a.titles?.[0]?.title,
    authors: (a.creators ?? []).map((c: Creator) => (c.familyName ? (c.givenName ? `${c.familyName}, ${c.givenName}` : c.familyName) : c.name ?? '')).filter(Boolean),
    year: year ? Number(year) : undefined,
    journal: arxiv ? 'arXiv' : a.container?.title ?? a.publisher?.name ?? (typeof a.publisher === 'string' ? a.publisher : undefined),
    doi: arxiv ? doi : a.doi ?? doi,
    url: arxiv ? 'https://arxiv.org/abs/' + doi.replace(/^10\.48550\/arxiv\./i, '') : a.url,
    abstract: abs ? String(abs).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : undefined,
    keywords: [...new Set<string>((a.subjects ?? []).map((s: { subject?: string }) => s.subject).filter((s: unknown): s is string => typeof s === 'string' && s.length < 80 && !/^FOS:/.test(s)))],
    // a preprint is cited like an article ("arXiv" in the journal's place)
    type: arxiv || general === 'preprint' || general === 'journalarticle' ? 'article'
      : general === 'dissertation' ? 'thesis'
      : general === 'report' ? 'report'
      : general === 'book' ? 'book'
      : general === 'bookchapter' ? 'incollection'
      : general === 'conferencepaper' ? 'inproceedings'
      : 'misc',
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
