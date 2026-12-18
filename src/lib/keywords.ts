/**
 * Keyword profile of a set of papers, used to find and rank recommendations by content.
 * English terms come from titles, abstracts, keywords and the start of the full text
 * (Japanese / Chinese papers usually carry an English title and abstract there);
 * CJK terms (katakana words, kanji compounds) come from titles.
 */
import type { Paper } from '../db';

const STOP = new Set(
  `a an the and or of in on at to for from by with without into onto as is are was were be been being this that these those it its
their our we they he she his her which who whom whose what when where why how not no nor but if then than so such both each other
more most less least very can could may might shall should will would must do does did done have has had having about above after
again against all any because before below between during further here once only over own same some too under until up down out off
while through also there via per using use used based study studies analysis analyses method methods result results paper research
journal university department faculty institute vol volume pp fig figure figures table tables received accepted published proceedings
keywords keyword abstract introduction conclusion conclusions japan japanese china chinese tokyo kyoto osaka society transactions report
reports school graduate student professor member members bulletin case cases data present presented shown show shows found find
findings new one two three four five first second third et al pdf www http https doi org ac co com edition english summary title
author authors corresponding email e-mail mail page pages part section chapter aim purpose order make made effect effects relationship
relation relations different difference differences factor factors evaluation examination investigation consider considered considering
clarify clarified total type types number numbers value values point points high low well various respectively within among however
therefore thus whereas although library electronic service nii archit plann environ engng copyright rights reserved article articles
issue issues approach approaches paper's work works proposed propose describe described discussion discuss significant significantly
obtained obtain conducted carried compared comparison model models main major important example examples term terms year years time
times field fields level levels kind kinds focus focused focusing aspect aspects addition additional several many much like little
large small great general generally specific specifically possible following follows below above respect regarding toward towards`.split(/\s+/),
);

/** broad words (and journal-name words) that say little about the topic on their own; still useful inside a phrase */
const GENERIC = new Set(
  `urban city cities environment environmental space spaces spatial area areas planning plan plans design designs view views image images
change changes characteristic characteristics form forms element elements structure structures system systems process processes
development social public people human health quality condition conditions feature features region regional local global information
impact role management activity activities building buildings architecture architectural science sciences engineering technology land
user users experience natural nature resource resources behavior behaviour residents resident community communities policy policies
country countries world international national state public private sustainable sustainability index indices measure measures
evaluate evaluated assessment perception perceptions research studies student students review`.split(/\s+/).map(stem),
);
const isGeneric = (k: string) => k.split(' ').every((w) => GENERIC.has(w));

const CJK = /[぀-ヿ㐀-鿿]/;

function stem(w: string) {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) return w.slice(0, -1);
  return w;
}

/** English unigrams and bigrams (stemmed) → their surface form */
export function englishTerms(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const words = text.toLowerCase().match(/[a-z][a-z']{2,}/g) ?? [];
  const ok = (w?: string) => !!w && w.length >= 4 && w.length <= 15 && !STOP.has(w) && /[aeiouy]/.test(w);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!ok(w)) continue;
    const s = stem(w);
    if (!out.has(s)) out.set(s, w);
    const n = words[i + 1];
    if (ok(n) && stem(n) !== s) {
      const k = s + ' ' + stem(n);
      if (!out.has(k)) out.set(k, w + ' ' + n);
    }
  }
  return out;
}

/** katakana words (≥3) and kanji compounds (2–6) */
export function cjkTerms(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(/[゠-ヿー]{3,}|[㐀-鿿]{2,6}/g)) out.add(m[0]);
  return out;
}

export interface Profile {
  en: Map<string, number>; // stemmed term → weight
  ja: Map<string, number>;
  surface: Map<string, string>;
  query: string; // OpenAlex search query ('' when there is nothing usable)
  keywords: string[]; // shown to the user
  norm: number;
  core: Set<string>; // the most characteristic terms: a recommendation must match one of them
}

function paperText(p: Paper) {
  return [p.title, p.abstract ?? '', p.keywords.join(' '), p.tags.join(' '), (p.fullText || p.ocrText || '').slice(0, 5000)].join('\n');
}

export function buildProfile(papers: Paper[]): Profile {
  const N = papers.length;
  const minDf = N >= 4 ? 2 : 1;
  const df = new Map<string, number>();
  const surfaceCount = new Map<string, Map<string, number>>();
  const jdf = new Map<string, number>();
  for (const p of papers) {
    for (const [k, s] of englishTerms(paperText(p))) {
      df.set(k, (df.get(k) ?? 0) + 1);
      const sc = surfaceCount.get(k) ?? new Map<string, number>();
      sc.set(s, (sc.get(s) ?? 0) + 1);
      surfaceCount.set(k, sc);
    }
    for (const k of cjkTerms(p.title + ' ' + p.keywords.join(' '))) jdf.set(k, (jdf.get(k) ?? 0) + 1);
  }
  const surface = new Map<string, string>();
  for (const [k, sc] of surfaceCount) surface.set(k, [...sc].sort((a, b) => b[1] - a[1])[0][0]);

  // a bigram is kept only when both its words are themselves recurring (filters names and OCR noise)
  const en = new Map<string, number>();
  for (const [k, d] of df) {
    if (d < minDf) continue;
    const parts = k.split(' ');
    if (parts.length === 2 && parts.some((w) => (df.get(w) ?? 0) < Math.max(minDf, Math.min(3, d)))) continue;
    en.set(k, (d / N) * (parts.length === 2 ? 1.6 : 1) * (isGeneric(k) ? 0.25 : 1));
  }
  const top = [...en].sort((a, b) => b[1] - a[1]).slice(0, 40);
  const enTop = new Map(top);

  const ja = new Map<string, number>();
  for (const [k, d] of jdf) if (d >= minDf) ja.set(k, d / N);
  const jaTop = new Map([...ja].sort((a, b) => b[1] - a[1]).slice(0, 25));

  // search query: the most shared phrases, plus single words if there are few phrases
  const specific = top.filter(([k]) => !isGeneric(k));
  const core = new Set(specific.slice(0, 6).map(([k]) => k));
  // search phrases must be shared by a fair part of the papers, not just two of them
  const minQueryDf = Math.max(minDf, Math.ceil(N * 0.15));
  const bigrams = specific.filter(([k]) => k.includes(' ') && (df.get(k) ?? 0) >= minQueryDf).slice(0, 4).map(([k]) => k);
  const covered = new Set(bigrams.flatMap((b) => b.split(' ')));
  const unigrams = specific.filter(([k]) => !k.includes(' ') && !covered.has(k)).slice(0, bigrams.length >= 2 ? 0 : 3 - bigrams.length).map(([k]) => k);
  const qTerms = [...bigrams, ...unigrams];
  const query = qTerms.map((k) => (k.includes(' ') ? `"${surface.get(k) ?? k}"` : surface.get(k) ?? k)).join(' OR ');

  const weights = [...enTop.values()].sort((a, b) => b - a);
  const norm = weights.slice(0, 6).reduce((a, b) => a + b, 0) || 1;
  return { en: enTop, ja: jaTop, surface, query, keywords: qTerms.map((k) => surface.get(k) ?? k), norm, core };
}

/** 0..1 — how well a candidate's title/abstract matches the profile; also the matched keywords */
export function textScore(pr: Profile, title: string, abstract?: string): { score: number; terms: string[]; core: boolean; context: number } {
  if (!pr.en.size && !pr.ja.size) return { score: 0, terms: [], core: false, context: 0 };
  const inTitle = englishTerms(title);
  const inAbs = abstract ? englishTerms(abstract) : new Map<string, string>();
  const coreWords = new Set([...pr.core].flatMap((k) => k.split(' ')));
  let s = 0;
  let core = false;
  // context: matched topic words beyond the core phrase itself ("street", "visual"…) — separates
  // e.g. "sequence landscape" in landscape studies from "sequence landscape" in protein biology
  let context = 0;
  const hits: [string, number][] = [];
  for (const [k, w] of pr.en) {
    const f = inTitle.has(k) ? 1 : inAbs.has(k) ? 0.5 : 0;
    if (!f) continue;
    s += w * f;
    hits.push([k, w * f]);
    if (pr.core.has(k)) core = true;
    if (!k.includes(' ') && !coreWords.has(k) && !GENERIC.has(k)) context++;
  }
  if (CJK.test(title)) {
    for (const [k, w] of pr.ja) if (title.includes(k)) (s += w * 1.2, hits.push([k, w]), w >= 0.15 && (core = true), context++);
  }
  const terms = hits
    .sort((a, b) => b[1] - a[1])
    .map(([k]) => pr.surface.get(k) ?? k)
    .filter((k, i, arr) => !arr.some((o, j) => j !== i && o !== k && o.split(' ').includes(k)))
    .slice(0, 4);
  return { score: Math.min(1, s / pr.norm), terms, core, context };
}

/** character-bigram similarity, works for titles without spaces (Japanese/Chinese) */
export function bigramSimilarity(a: string, b: string) {
  const g = (s: string) => {
    const t = s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    const set = new Set<string>();
    for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2));
    return set;
  };
  const A = g(a),
    B = g(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  A.forEach((x) => B.has(x) && inter++);
  return (2 * inter) / (A.size + B.size);
}
