/**
 * Paper recommendations from OpenAlex (free scholarly database, https://openalex.org).
 * Runs only when the user clicks "update"; results are saved per scope (whole library or one collection).
 *
 * Signals, for the papers in the chosen scope:
 *  - content: keywords extracted from the papers (titles, abstracts, English parts of the full text),
 *    used both to search OpenAlex and to rank / filter every candidate
 *  - citations, for papers found in OpenAlex ("seeds"): their "related works", references shared
 *    by several seeds, and newer works that cite the seeds
 */
import { db, type Paper, type RecItem, type Recommendation } from '../db';
import { norm, titleSimilarity } from './crossref';
import { bigramSimilarity, buildProfile, textScore } from './keywords';
import { t } from '../i18n';

const API = 'https://api.openalex.org';
const MAX_SEEDS = 50; // OpenAlex OR-filters accept up to 100 values; keep URLs short
const LATEST_YEARS = 3;
const KEEP = 40;

export function getApiKey() {
  return localStorage.getItem('rr.oaKey') ?? '';
}
export function setApiKey(k: string) {
  if (k) localStorage.setItem('rr.oaKey', k);
  else localStorage.removeItem('rr.oaKey');
}

export class RecError extends Error {}

async function oa(path: string, params: Record<string, string>) {
  const q = new URLSearchParams(params);
  const key = getApiKey();
  if (key) q.set('api_key', key);
  let res: Response;
  try {
    res = await fetch(`${API}${path}?${q}`);
  } catch {
    throw new RecError(t('网络错误，无法连接 OpenAlex'));
  }
  if (res.status === 429) throw new RecError(t('今天的免费查询额度已用完，请明天再试，或设置 OpenAlex API Key'));
  if (!res.ok) throw new RecError(t('OpenAlex 返回错误（{s}）', { s: res.status }));
  return res.json();
}

const shortId = (u: string) => u.replace('https://openalex.org/', '');
const cleanDoi = (d?: string | null) =>
  d ? d.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/[�￿\s].*$/, '').replace(/[.,;)\]}>]+$/, '').toLowerCase().trim() : '';

interface Work {
  id: string;
  doi?: string | null;
  title?: string | null;
  publication_year?: number | null;
  publication_date?: string | null;
  authorships?: { author?: { display_name?: string } }[];
  primary_location?: { source?: { display_name?: string } | null; landing_page_url?: string | null } | null;
  biblio?: { volume?: string | null; issue?: string | null; first_page?: string | null; last_page?: string | null };
  cited_by_count?: number;
  abstract_inverted_index?: Record<string, number[]> | null;
  open_access?: { oa_url?: string | null } | null;
  related_works?: string[];
  primary_topic?: { field?: { display_name?: string } } | null;
  referenced_works?: string[];
}

const DETAIL_FIELDS =
  'id,doi,title,publication_year,publication_date,authorships,primary_location,biblio,cited_by_count,abstract_inverted_index,open_access,type,primary_topic';

function abstractText(inv?: Record<string, number[]> | null) {
  if (!inv) return undefined;
  const words: string[] = [];
  for (const [w, pos] of Object.entries(inv)) for (const p of pos) words[p] = w;
  const s = words.filter(Boolean).join(' ').replace(/^abstract\s*/i, '');
  return s.length > 1500 ? s.slice(0, 1500) + '…' : s || undefined;
}

/** "Yann LeCun" → "LeCun, Yann" */
function authorName(n: string) {
  const parts = n.trim().split(/\s+/);
  if (parts.length < 2) return n.trim();
  return `${parts[parts.length - 1]}, ${parts.slice(0, -1).join(' ')}`;
}

function toItem(w: Work): RecItem {
  const doi = cleanDoi(w.doi);
  const b = w.biblio ?? {};
  return {
    oaId: shortId(w.id),
    title: (w.title ?? '').replace(/<[^>]+>/g, '').trim(),
    authors: (w.authorships ?? []).map((a) => a.author?.display_name).filter(Boolean).slice(0, 25).map((n) => authorName(n!)),
    year: w.publication_year ?? undefined,
    date: w.publication_date ?? undefined,
    journal: w.primary_location?.source?.display_name ?? undefined,
    volume: b.volume ?? undefined,
    issue: b.issue ?? undefined,
    pages: b.first_page ? (b.last_page && b.last_page !== b.first_page ? `${b.first_page}-${b.last_page}` : b.first_page) : undefined,
    doi: doi || undefined,
    url: doi ? `https://doi.org/${doi}` : w.primary_location?.landing_page_url ?? `https://openalex.org/${shortId(w.id)}`,
    oaUrl: w.open_access?.oa_url ?? undefined,
    abstract: abstractText(w.abstract_inverted_index),
    citedBy: w.cited_by_count ?? 0,
    score: 0,
    seedPaperIds: [],
    citesSeeds: 0,
  };
}

/** collection + all its sub-collections */
export async function scopePapers(scope: string): Promise<Paper[]> {
  const papers = await db.papers.toArray();
  if (scope === 'all') return papers;
  const cols = await db.collections.toArray();
  const ids = new Set([scope]);
  let grown = true;
  while (grown) {
    grown = false;
    for (const c of cols) if (c.parentId && ids.has(c.parentId) && !ids.has(c.id)) (ids.add(c.id), (grown = true));
  }
  return papers.filter((p) => p.collectionIds.some((c) => ids.has(c)));
}

// cache of title → OpenAlex id for papers without a DOI ('' = not found)
const TITLE_CACHE = 'rr.oaTitleIds';
function titleCache(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(TITLE_CACHE) || '{}');
  } catch {
    return {};
  }
}

async function chunks<T>(arr: T[], size: number, fn: (part: T[]) => Promise<void>) {
  for (let i = 0; i < arr.length; i += size) await fn(arr.slice(i, i + size));
}

/** does the OpenAlex record really belong to this library paper? (guards against DOIs picked up from a reference list) */
function sameWork(oaTitle: string, p: Paper) {
  if (!oaTitle) return true;
  if (titleSimilarity(oaTitle, p.title) >= 0.5 || bigramSimilarity(oaTitle, p.title) >= 0.5) return true;
  // Japanese/Chinese papers: the English title is usually near the start of the text
  const head = norm((p.fullText ?? '').slice(0, 6000) + ' ' + (p.abstract ?? ''));
  const words = norm(oaTitle).split(' ').filter((w) => w.length > 2);
  if (head && words.length) {
    const found = words.filter((w) => head.includes(w)).length;
    if (found / words.length >= 0.7) return true;
  }
  if (!p.fullText && /[぀-ヿ㐀-鿿]/.test(p.title) !== /[぀-ヿ㐀-鿿]/.test(oaTitle)) return true; // can't tell
  return false;
}

export async function buildRecommendations(scope: string, onProgress?: (msg: string) => void): Promise<Recommendation> {
  const all = await scopePapers(scope);
  if (!all.length) throw new RecError(t('这个文献集里还没有文献'));
  const seedsPapers = [...all].sort((a, b) => b.addedAt - a.addedAt).slice(0, MAX_SEEDS);
  const profile = buildProfile(all);

  // ---- 1. find the seeds in OpenAlex ----
  onProgress?.(t('正在 OpenAlex 中查找你的文献…'));
  const seedWorks: Work[] = [];
  const oaToPaper = new Map<string, string>();
  const badDoi: { paperId: string; doi: string; oaTitle: string }[] = [];
  const byDoi = new Map<string, Paper>();
  for (const p of seedsPapers) {
    const d = cleanDoi(p.doi);
    if (d && !/[|,]/.test(d)) byDoi.set(d, p);
  }
  const SEED_FIELDS = 'id,doi,title,related_works,referenced_works,primary_topic';
  await chunks([...byDoi.keys()], 50, async (dois) => {
    const r = await oa('/works', { filter: 'doi:' + dois.join('|'), 'per-page': '100', select: SEED_FIELDS });
    for (const w of r.results as Work[]) {
      const p = byDoi.get(cleanDoi(w.doi));
      if (!p || oaToPaper.has(shortId(w.id))) continue;
      if (!sameWork(w.title ?? '', p)) {
        badDoi.push({ paperId: p.id, doi: cleanDoi(w.doi), oaTitle: w.title ?? '' });
        continue;
      }
      seedWorks.push(w);
      oaToPaper.set(shortId(w.id), p.id);
    }
  });

  // papers without a (usable) DOI and with a Latin-script title: match by title (cached; ≤ 8 new lookups per run)
  const found = new Set(oaToPaper.values());
  const bad = new Set(badDoi.map((b) => b.paperId));
  const noDoi = seedsPapers.filter((p) => !found.has(p.id) && (!byDoi.size || !cleanDoi(p.doi) || bad.has(p.id)) && p.title.length > 15 && !/[぀-ヿ㐀-鿿]/.test(p.title));
  const cache = titleCache();
  const cachedIds: { id: string; paper: Paper }[] = [];
  let lookups = 0;
  for (const p of noDoi) {
    const key = norm(p.title);
    if (key in cache) {
      if (cache[key]) cachedIds.push({ id: cache[key], paper: p });
      continue;
    }
    if (lookups >= 8) continue;
    lookups++;
    const r = await oa('/works', { search: p.title.replace(/[^\p{L}\p{N}\s-]/gu, ' '), 'per-page': '3', select: 'id,title' });
    const hit = (r.results as Work[]).find((w) => w.title && titleSimilarity(w.title, p.title) >= 0.8);
    cache[key] = hit ? shortId(hit.id) : '';
    if (hit) cachedIds.push({ id: shortId(hit.id), paper: p });
  }
  localStorage.setItem(TITLE_CACHE, JSON.stringify(cache));
  if (cachedIds.length) {
    const want = new Map(cachedIds.map((c) => [c.id, c.paper]));
    await chunks([...want.keys()], 50, async (ids) => {
      const r = await oa('/works', { filter: 'openalex:' + ids.join('|'), 'per-page': '100', select: SEED_FIELDS });
      for (const w of r.results as Work[]) {
        const p = want.get(shortId(w.id));
        if (p && !oaToPaper.has(shortId(w.id))) (seedWorks.push(w), oaToPaper.set(shortId(w.id), p.id));
      }
    });
  }
  if (!seedWorks.length && !profile.query) throw new RecError(t('没有在 OpenAlex 找到这些文献，也没能从文献中提取到英文关键词，无法推荐'));
  const seedIds = [...oaToPaper.keys()];
  const seedSet = new Set(seedIds);

  // ---- 2. candidates ----
  interface Cand { graph: number; seeds: Set<string>; cites: number; search: number; recent: boolean; work?: Work }
  const cands = new Map<string, Cand>();
  const cand = (id: string) => {
    let c = cands.get(id);
    if (!c) cands.set(id, (c = { graph: 0, seeds: new Set(), cites: 0, search: 0, recent: false }));
    return c;
  };
  for (const w of seedWorks) {
    const pid = oaToPaper.get(shortId(w.id))!;
    for (const r of w.related_works ?? []) (cand(shortId(r)).graph += 1, cand(shortId(r)).seeds.add(pid));
    for (const r of w.referenced_works ?? []) (cand(shortId(r)).graph += 0.6, cand(shortId(r)).seeds.add(pid));
  }
  const takeWork = (w: Work) => {
    const c = cand(shortId(w.id));
    if (!c.work) {
      const cited = (w.referenced_works ?? []).map(shortId).filter((r) => seedSet.has(r));
      c.cites = cited.length;
      c.graph += 1.2 * cited.length;
      cited.forEach((r) => c.seeds.add(oaToPaper.get(r)!));
      c.work = w;
    }
    return c;
  };

  onProgress?.(t('正在查找相关和最新的论文…'));
  const today = new Date().toISOString().slice(0, 10);
  const since = new Date(Date.now() - LATEST_YEARS * 365.25 * 864e5).toISOString().slice(0, 10);
  const CITING_FIELDS = DETAIL_FIELDS + ',referenced_works';
  const TYPES = 'type:article|preprint|review|book-chapter';
  const jobs: Promise<void>[] = [];
  if (seedIds.length) {
    const citesFilter = 'cites:' + seedIds.join('|');
    jobs.push(
      oa('/works', { filter: `${citesFilter},from_publication_date:${since},to_publication_date:${today},${TYPES}`, sort: 'publication_date:desc', 'per-page': '200', select: CITING_FIELDS }).then((r) => {
        for (const w of r.results as Work[]) takeWork(w).recent = true;
      }),
      oa('/works', { filter: `${citesFilter},${TYPES}`, sort: 'cited_by_count:desc', 'per-page': '100', select: CITING_FIELDS }).then((r) => {
        for (const w of r.results as Work[]) takeWork(w);
      }),
    );
  }
  if (profile.query) {
    // content search on the keywords of your papers (OpenAlex ranks by relevance)
    jobs.push(
      oa('/works', { search: profile.query, filter: TYPES, 'per-page': '100', select: CITING_FIELDS }).then((r) => {
        (r.results as Work[]).forEach((w, i, arr) => (takeWork(w).search = Math.max(cand(shortId(w.id)).search, 1 - i / arr.length)));
      }),
      oa('/works', { search: profile.query, filter: `from_publication_date:${since},to_publication_date:${today},${TYPES}`, 'per-page': '100', select: CITING_FIELDS }).then((r) => {
        (r.results as Work[]).forEach((w, i, arr) => {
          const c = takeWork(w);
          c.recent = true;
          c.search = Math.max(c.search, 0.8 * (1 - i / arr.length));
        });
      }),
    );
  }
  await Promise.all(jobs);

  // ---- 3. drop what is already in the library or dismissed ----
  const library = await db.papers.toArray();
  const libDois = new Set(library.map((p) => cleanDoi(p.doi)).filter(Boolean));
  const libTitles = new Set(library.map((p) => norm(p.title)));
  const old = await db.recommendations.get(scope);
  const dismissed = new Set(old?.dismissed ?? []);
  for (const id of seedIds) cands.delete(id);
  for (const id of dismissed) cands.delete(id);
  for (const id of old?.done ?? []) cands.delete(id);

  // ---- 4. details for the strongest citation-graph candidates ----
  onProgress?.(t('正在整理推荐结果…'));
  const missing = [...cands.entries()]
    .filter(([, c]) => !c.work)
    .sort((a, b) => b[1].graph - a[1].graph)
    .slice(0, 100)
    .map(([id]) => id);
  await chunks(missing, 100, async (ids) => {
    const r = await oa('/works', { filter: 'openalex:' + ids.join('|'), 'per-page': '100', select: DETAIL_FIELDS });
    for (const w of r.results as Work[]) {
      const c = cands.get(shortId(w.id));
      if (c) c.work = w;
    }
  });

  // ---- 5. score: content match first, citation links second ----
  const hasProfile = profile.en.size > 0 || profile.ja.size > 0;
  const graphScale = seedIds.length >= 3 ? 3 : 1.5;
  const items: (RecItem & { recent: boolean })[] = [];
  const seen = new Set<string>();
  const fieldOf = (w?: Work) => w?.primary_topic?.field?.display_name ?? '';
  const scored = [...cands.values()]
    .filter((c) => c.work?.title)
    .map((c) => ({ c, ts: textScore(profile, c.work!.title!, abstractText(c.work!.abstract_inverted_index)) }));

  // subject fields of this collection: from your papers found in OpenAlex and from clear content matches
  const votes = new Map<string, number>();
  const vote = (f: string, w: number) => f && votes.set(f, (votes.get(f) ?? 0) + w);
  for (const w of seedWorks) vote(fieldOf(w), 5);
  for (const { c, ts } of scored) if (ts.core && ts.context >= 2) vote(fieldOf(c.work), 1);
  const totalVotes = [...votes.values()].reduce((a, b) => a + b, 0);
  const fieldOk = (f: string) => !totalVotes || !f || (votes.get(f) ?? 0) / totalVotes >= 0.1;

  for (const { c, ts } of scored) {
    const item = toItem(c.work!);
    const nt = norm(item.title);
    if (!nt || seen.has(nt) || libTitles.has(nt) || (item.doi && libDois.has(item.doi))) continue;
    const graph = Math.min(1, c.graph / graphScale);
    const strongGraph = c.seeds.size >= 2 && c.graph >= 2;
    // off-topic guards: a content match must hit a core keyword, and come from one of your subject fields
    // (or bring other topic words along); papers tied to several of your papers are always kept
    if (!strongGraph && hasProfile) {
      if (ts.score < 0.2 || !ts.core) continue;
      if (!fieldOk(fieldOf(c.work)) && ts.context < 3) continue;
    }
    seen.add(nt);
    item.score = Math.round((2.2 * ts.score + 1.2 * graph + 0.6 * c.search + 0.1 * Math.log10(1 + item.citedBy)) * 100) / 100;
    item.seedPaperIds = [...c.seeds];
    item.citesSeeds = c.cites;
    item.terms = ts.terms;
    items.push({ ...item, recent: c.recent });
  }

  const strip = ({ recent: _r, ...x }: RecItem & { recent: boolean }): RecItem => x;
  const related = [...items].sort((a, b) => b.score - a.score || b.citedBy - a.citedBy).slice(0, KEEP).map(strip);
  const latest = items
    .filter((x) => x.recent && (x.date ?? '') <= today)
    .sort((a, b) => b.score - a.score)
    .slice(0, KEEP)
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
    .map(strip);

  const rec: Recommendation = {
    id: scope,
    updatedAt: Date.now(),
    seedCount: seedWorks.length,
    paperCount: all.length,
    keywords: profile.keywords,
    badDoi,
    related,
    latest,
    dismissed: [...dismissed],
    done: old?.done ?? [],
  };
  await db.recommendations.put(rec);
  onProgress?.('');
  return rec;
}

export async function dismissRec(scope: string, oaId: string) {
  const r = await db.recommendations.get(scope);
  if (!r) return;
  await db.recommendations.put({
    ...r,
    dismissed: [...new Set([...r.dismissed, oaId])],
    related: r.related.filter((x) => x.oaId !== oaId),
    latest: r.latest.filter((x) => x.oaId !== oaId),
  });
}

/** the user has finished with this paper: remove it from the list (and from future updates) */
export async function markDone(scope: string, oaId: string) {
  const r = await db.recommendations.get(scope);
  if (!r) return;
  await db.recommendations.put({
    ...r,
    done: [...new Set([...(r.done ?? []), oaId])],
    related: r.related.filter((x) => x.oaId !== oaId),
    latest: r.latest.filter((x) => x.oaId !== oaId),
  });
}

export async function clearDone(scope: string) {
  const r = await db.recommendations.get(scope);
  if (r) await db.recommendations.put({ ...r, done: [] });
}

export async function clearDismissed(scope: string) {
  const r = await db.recommendations.get(scope);
  if (r) await db.recommendations.put({ ...r, dismissed: [] });
}
