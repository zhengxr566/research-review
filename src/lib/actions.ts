import { papersLeaving } from './sheets';
import { nanoid } from 'nanoid';
import { db, type Annotation, type Paper, type Topic, type TopicItem, type TopicDoc, type Category } from '../db';
import { extractInfo } from './pdf';
import { allPdfIds, deletePdfs, readPdf, savePdf } from './storage';
import { resolveMetadata } from './crossref';
import { isAutoKey, lastName, makeCiteKey, parseBibTeX, renameCite } from './citation';
import { DEGREE, mainTitle, readName, splitNames } from './names';
import { PALETTE } from './marks';
import { t } from '../i18n';

async function citeKeys(): Promise<Set<string>> {
  const all = await db.papers.toArray();
  return new Set(all.map((p) => p.citeKey));
}

function newPaper(partial: Partial<Paper>): Omit<Paper, 'citeKey'> {
  return {
    id: nanoid(),
    title: partial.title || t('(无标题)'),
    authors: partial.authors ?? [],
    year: partial.year,
    journal: partial.journal,
    volume: partial.volume,
    issue: partial.issue,
    pages: partial.pages,
    doi: partial.doi,
    url: partial.url,
    abstract: partial.abstract,
    keywords: partial.keywords ?? [],
    tags: partial.tags ?? [],
    collectionIds: partial.collectionIds ?? [],
    favorite: false,
    read: false,
    addedAt: Date.now(),
    hasFile: false,
    type: partial.type,
  };
}

export async function importPdfFiles(files: File[], collectionId?: string | null, onProgress?: (msg: string) => void) {
  const ids: string[] = [];
  for (const file of files) {
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') continue;
    onProgress?.(t('正在导入 {name} …', { name: file.name }));
    const buf = await file.arrayBuffer();
    let info;
    try {
      info = await extractInfo(buf.slice(0), file.name);
    } catch (e) {
      console.error(e);
      info = { title: file.name.replace(/\.pdf$/i, ''), authors: [], fullText: '' } as Awaited<ReturnType<typeof extractInfo>>;
    }
    let meta: Partial<Paper> = { title: info.title, authors: info.authors, year: info.year, doi: info.doi };
    try {
      onProgress?.(info.doi ? t('正在通过 DOI 获取元数据 {doi} …', { doi: info.doi }) : t('正在联网查找文献信息…'));
      const cr = await resolveMetadata(meta);
      if (cr) meta = { ...meta, ...cr };
    } catch {
      /* offline: keep extracted metadata */
    }
    const p = newPaper({ ...meta, collectionIds: collectionId ? [collectionId] : [] });
    const paper: Paper = { ...p, citeKey: makeCiteKey(p, await citeKeys()), hasFile: true, fileName: file.name, fullText: info.fullText };
    await savePdf(paper.id, buf);
    await db.papers.add(paper);
    ids.push(paper.id);
  }
  onProgress?.('');
  return ids;
}

export async function addManualPaper(partial: Partial<Paper>): Promise<string> {
  const p = newPaper(partial);
  const paper: Paper = { ...p, citeKey: partial.citeKey || makeCiteKey(p, await citeKeys()) };
  await db.papers.add(paper);
  return paper.id;
}

export async function importBibTeX(text: string, collectionId?: string | null) {
  const entries = parseBibTeX(text);
  const keys = await citeKeys();
  for (const e of entries) {
    const p = newPaper({ ...e, collectionIds: collectionId ? [collectionId] : [] });
    let key = e.citeKey && !keys.has(e.citeKey) ? e.citeKey : makeCiteKey(p, keys);
    keys.add(key);
    const paper: Paper = { ...p, citeKey: key };
    await db.papers.add(isAutoKey(paper) ? paper : { ...paper, keyOwn: true }); // the file's own key may be in use in LaTeX
  }
  return entries.length;
}

export async function attachPdf(paperId: string, file: File) {
  const buf = await file.arrayBuffer();
  let fullText = '';
  try {
    fullText = (await extractInfo(buf.slice(0), file.name)).fullText;
  } catch {
    /* ignore */
  }
  await savePdf(paperId, buf);
  await db.papers.update(paperId, { hasFile: true, fileName: file.name, fullText });
}

export async function updatePaper(id: string, changes: Partial<Paper>) {
  if (!['authors', 'year', 'title', 'citeKey'].some((k) => k in changes)) return void (await db.papers.update(id, changes));
  await db.transaction('rw', db.papers, db.topicDocs, async () => {
    const was = await db.papers.get(id);
    if (!was) return;
    const next: Paper = { ...was, ...changes };
    let key = was.citeKey;
    if ('citeKey' in changes) {
      // written by the user: kept from now on; emptied: made from author and year again
      const own = (changes.citeKey ?? '').replace(/[\s,;@[\]{}]/g, '');
      const taken = await otherKeys(was);
      key = own || makeCiteKey(next, taken);
      if (own) for (let i = 0; taken.has(key); i++) key = own + String.fromCharCode(97 + i);
      changes = { ...changes, keyOwn: own ? true : undefined };
    } else if (isAutoKey(was) && !isAutoKey(next)) key = makeCiteKey(next, await otherKeys(was));
    await db.papers.update(id, { ...changes, citeKey: key });
    await citeRenamed(was.citeKey, key);
  });
}
/** the keys of all other papers (the paper's own key counts if another one has it too) */
async function otherKeys(p: Paper): Promise<Set<string>> {
  const keys = (await db.papers.orderBy('citeKey').keys()) as string[];
  const at = keys.indexOf(p.citeKey);
  if (at >= 0) keys.splice(at, 1);
  return new Set(keys);
}
/** memos and drafts follow a changed key, unless another paper still has the old one */
async function citeRenamed(from: string, to: string) {
  if (from === to || !from || (await db.papers.where('citeKey').equals(from).count())) return;
  for (const d of await db.topicDocs.toArray()) {
    const content = renameCite(d.content, from, to);
    if (content !== d.content) await db.topicDocs.update(d.id, { content, updatedAt: Date.now() });
  }
}
/**
 * Keys that do not fit author and year (corrected before keys followed them, or made by an earlier version) are made
 * again; memos and drafts follow, keys the user wrote stay. Returns how many changed.
 */
export async function renewKeys(): Promise<number> {
  return db.transaction('rw', db.papers, db.topicDocs, async () => {
    // the oldest first, so that every device gives the same letters to papers of one author and year
    const list = (await db.papers.toArray()).filter((p) => !p.keyOwn && !isAutoKey(p)).sort((x, y) => x.addedAt - y.addedAt || (x.id < y.id ? -1 : 1));
    for (const p of list) {
      const to = makeCiteKey(p, await otherKeys(p));
      await db.papers.update(p.id, { citeKey: to });
      await citeRenamed(p.citeKey, to);
    }
    return list.length;
  });
}

export async function deletePapers(ids: string[]) {
  await papersLeaving(ids);
  await deletePdfs(ids);
  await db.transaction('rw', [db.papers, db.annotations, db.topicItems, db.questionLinks, db.ocrPages], async () => {
    await db.papers.bulkDelete(ids);
    await db.ocrPages.where('paperId').anyOf(ids).delete();
    await db.questionLinks.where('paperId').anyOf(ids).delete();
    await db.annotations.where('paperId').anyOf(ids).delete();
    await db.topicItems.where('paperId').anyOf(ids).delete();
  });
}

// ---------------- collections ----------------
export async function createCollection(name: string, parentId: string | null = null) {
  const id = nanoid();
  await db.collections.add({ id, name, parentId, order: Date.now() });
  return id;
}
export async function deleteCollection(id: string) {
  const all = await db.collections.toArray();
  const toDelete = new Set([id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const c of all) if (c.parentId && toDelete.has(c.parentId) && !toDelete.has(c.id)) (toDelete.add(c.id), (changed = true));
  }
  await db.transaction('rw', db.collections, db.papers, db.recommendations, async () => {
    await db.collections.bulkDelete([...toDelete]);
    await db.recommendations.bulkDelete([...toDelete]);
    await db.papers.toCollection().modify((p) => {
      p.collectionIds = p.collectionIds.filter((c) => !toDelete.has(c));
    });
  });
}
export async function addPapersToCollection(paperIds: string[], collectionId: string) {
  await db.papers
    .where('id')
    .anyOf(paperIds)
    .modify((p) => {
      if (!p.collectionIds.includes(collectionId)) p.collectionIds.push(collectionId);
    });
}
export async function removePapersFromCollection(paperIds: string[], collectionId: string) {
  await db.papers
    .where('id')
    .anyOf(paperIds)
    .modify((p) => {
      p.collectionIds = p.collectionIds.filter((c) => c !== collectionId);
    });
}

// ---------------- annotations ----------------
export async function addAnnotation(a: Omit<Annotation, 'id' | 'createdAt' | 'topicItemIds'> & { topicItemIds?: string[] }) {
  const ann: Annotation = { ...a, id: nanoid(), createdAt: Date.now(), topicItemIds: a.topicItemIds ?? [] };
  await db.annotations.add(ann);
  return ann;
}
export async function deleteAnnotation(id: string) {
  await db.transaction('rw', db.annotations, db.topicItems, async () => {
    await db.annotations.delete(id);
    // keep topic excerpts, but unlink them from the removed highlight
    await db.topicItems.where('annotationId').equals(id).modify((t) => {
      delete t.annotationId;
    });
  });
}

// ---------------- topic folders & topics ----------------
export async function createTopic(name: string, folderId: string | null = null) {
  const id = nanoid();
  const categories: Category[] = [];
  const topic: Topic = { id, name, description: '', folderId, categories, createdAt: Date.now(), order: Date.now() };
  await db.topics.add(topic);
  await db.topicDocs.add({ id: nanoid(), topicId: id, title: t('Memo 总结'), kind: 'memo', content: '', updatedAt: Date.now(), order: 0 });
  return id;
}
export async function deleteTopic(id: string) {
  await db.transaction('rw', db.topics, db.topicItems, db.topicDocs, db.annotations, async () => {
    const items = await db.topicItems.where('topicId').equals(id).toArray();
    const itemIds = new Set(items.map((i) => i.id));
    await db.annotations.toCollection().modify((a) => {
      if (a.topicItemIds?.some((t) => itemIds.has(t))) a.topicItemIds = a.topicItemIds.filter((t) => !itemIds.has(t));
    });
    await db.topicItems.where('topicId').equals(id).delete();
    await db.topicDocs.where('topicId').equals(id).delete();
    await db.topics.delete(id);
  });
}
export async function updateTopic(id: string, changes: Partial<Topic>) {
  await db.topics.update(id, changes);
}
export async function addCategory(topicId: string, name: string) {
  const t = await db.topics.get(topicId);
  if (!t) return;
  const color = PALETTE[t.categories.length % PALETTE.length];
  const cat = { id: nanoid(), name, color };
  await db.topics.update(topicId, { categories: [...t.categories, cat] });
  return cat;
}

async function nextOrder(topicId: string) {
  const items = await db.topicItems.where('topicId').equals(topicId).toArray();
  return items.reduce((m, i) => Math.max(m, i.order), 0) + 1;
}

export async function addExcerptToTopic(opts: {
  topicId: string;
  paperId: string;
  text: string;
  page: number;
  annotationId?: string;
  categoryId?: string | null;
  labels?: string[];
  comment?: string;
}) {
  const item: TopicItem = {
    id: nanoid(),
    topicId: opts.topicId,
    type: 'excerpt',
    paperId: opts.paperId,
    annotationId: opts.annotationId,
    page: opts.page,
    text: opts.text,
    categoryId: opts.categoryId ?? null,
    labels: opts.labels ?? [],
    comment: opts.comment ?? '',
    order: await nextOrder(opts.topicId),
    createdAt: Date.now(),
  };
  await db.topicItems.add(item);
  if (opts.annotationId) {
    await db.annotations.where('id').equals(opts.annotationId).modify((a) => {
      a.topicItemIds = [...(a.topicItemIds ?? []), item.id];
    });
  }
  return item;
}

export async function addPapersToTopic(topicId: string, paperIds: string[]) {
  const existing = await db.topicItems.where('topicId').equals(topicId).toArray();
  let order = existing.reduce((m, i) => Math.max(m, i.order), 0);
  for (const pid of paperIds) {
    if (existing.some((e) => e.type === 'paper' && e.paperId === pid)) continue;
    await db.topicItems.add({
      id: nanoid(),
      topicId,
      type: 'paper',
      paperId: pid,
      text: '',
      categoryId: null,
      labels: [],
      comment: '',
      order: ++order,
      createdAt: Date.now(),
    });
  }
}

export async function updateTopicItem(id: string, changes: Partial<TopicItem>) {
  await db.topicItems.update(id, changes);
}
export async function deleteTopicItem(id: string) {
  await db.transaction('rw', db.topicItems, db.annotations, async () => {
    await db.topicItems.delete(id);
    await db.annotations.toCollection().modify((a) => {
      if (a.topicItemIds?.includes(id)) a.topicItemIds = a.topicItemIds.filter((t) => t !== id);
    });
  });
}

/** Move an item before another item (or to end of a category) — reorders the topic */
export async function moveTopicItem(itemId: string, targetCategoryId: string | null, beforeItemId: string | null) {
  const item = await db.topicItems.get(itemId);
  if (!item) return;
  const all = (await db.topicItems.where('topicId').equals(item.topicId).toArray()).sort((a, b) => a.order - b.order);
  const rest = all.filter((i) => i.id !== itemId);
  let idx = beforeItemId ? rest.findIndex((i) => i.id === beforeItemId) : -1;
  if (idx < 0) {
    // end of the target category
    let last = -1;
    rest.forEach((i, k) => {
      if (i.categoryId === targetCategoryId) last = k;
    });
    idx = last + 1 || rest.length;
  }
  rest.splice(idx, 0, { ...item, categoryId: targetCategoryId });
  await db.transaction('rw', db.topicItems, async () => {
    for (let k = 0; k < rest.length; k++) {
      await db.topicItems.update(rest[k].id, { order: k + 1, categoryId: rest[k].categoryId });
    }
  });
}

// ---------------- docs ----------------
export async function createTopicDoc(topicId: string, kind: TopicDoc['kind'], title: string, content = '') {
  const id = nanoid();
  await db.topicDocs.add({ id, topicId, title, kind, content, updatedAt: Date.now(), order: Date.now() });
  return id;
}
export async function updateTopicDoc(id: string, changes: Partial<TopicDoc>) {
  await db.topicDocs.update(id, { ...changes, updatedAt: Date.now() });
}
export async function deleteTopicDoc(id: string) {
  await db.topicDocs.delete(id);
}

// ---------------- backup ----------------
async function blobToBase64(b: Blob): Promise<string> {
  const buf = new Uint8Array(await b.arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}
function base64ToBlob(s: string): Blob {
  const bin = atob(s);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return new Blob([buf], { type: 'application/pdf' });
}

export async function exportBackup(includeFiles: boolean): Promise<Blob> {
  const data = {
    app: 'research-review',
    version: 1,
    exportedAt: new Date().toISOString(),
    papers: await db.papers.toArray(),
    collections: await db.collections.toArray(),
    annotations: await db.annotations.toArray(),
    topicFolders: await db.topicFolders.toArray(),
    topics: await db.topics.toArray(),
    topicItems: await db.topicItems.toArray(),
    topicDocs: await db.topicDocs.toArray(),
    questions: await db.questions.toArray(),
    questionLinks: await db.questionLinks.toArray(),
    questionNets: await db.questionNets.toArray(),
    netFolders: await db.netFolders.toArray(),
    cardImages: await db.cardImages.toArray(),
    sheets: await db.sheets.toArray(),
    sheetRows: await db.sheetRows.toArray(),
    boardCards: await db.boardCards.toArray(),
    boardEdges: await db.boardEdges.toArray(),
    cards: await db.cards.toArray(),
    cardLinks: await db.cardLinks.toArray(),
    cardTypes: await db.cardTypes.toArray(),
    files: includeFiles
      ? (
          await Promise.all(
            (await allPdfIds()).map(async (id) => {
              const buf = await readPdf(id);
              return buf ? { paperId: id, data: await blobToBase64(new Blob([buf])) } : null;
            }),
          )
        ).filter(Boolean)
      : [],
  };
  return new Blob([JSON.stringify(data)], { type: 'application/json' });
}

export async function importBackup(text: string) {
  const d = JSON.parse(text);
  if (d.app !== 'research-review') throw new Error(t('不是有效的备份文件'));
  await db.transaction('rw', db.tables, async () => {
    await db.papers.bulkPut(d.papers ?? []);
    await db.collections.bulkPut(d.collections ?? []);
    await db.annotations.bulkPut(d.annotations ?? []);
    await db.topicFolders.bulkPut(d.topicFolders ?? []);
    await db.topics.bulkPut(d.topics ?? []);
    await db.topicItems.bulkPut(d.topicItems ?? []);
    await db.topicDocs.bulkPut(d.topicDocs ?? []);
    await db.questions.bulkPut(d.questions ?? []);
    await db.questionLinks.bulkPut(d.questionLinks ?? []);
    await db.questionNets.bulkPut(d.questionNets ?? []);
    await db.netFolders.bulkPut(d.netFolders ?? []);
    await db.cardImages.bulkPut(d.cardImages ?? []);
    await db.sheets.bulkPut(d.sheets ?? []);
    await db.sheetRows.bulkPut(d.sheetRows ?? []);
    await db.boardCards.bulkPut(d.boardCards ?? []);
    await db.boardEdges.bulkPut(d.boardEdges ?? []);
    await db.cards.bulkPut(d.cards ?? []);
    await db.cardLinks.bulkPut(d.cardLinks ?? []);
    await db.cardTypes.bulkPut(d.cardTypes ?? []);
  });
  for (const f of d.files ?? []) await savePdf(f.paperId, await base64ToBlob(f.data).arrayBuffer());
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const CJK = '[\\u3000-\\u30ff\\u3400-\\u9fff\\uff00-\\uffef]';
const BROKEN_LINE = new RegExp(`(${CJK})[^\\S\\n]*\\n\\s*(?=${CJK})`, 'g');
/** a readable file name for a paper's PDF: 「高野, 佐々木 - 2007 - 景観の分析手法.pdf」; three authors or more: 「Smith et al. - …」 */
export function pdfFileName(p: Paper) {
  // 「高野 太郎」 has the family name first, unlike "Taro Takano"; an organisation's name stays whole
  const family = (n: string) => {
    const { fam, giv } = readName(n, true);
    return giv && !DEGREE.test(giv) ? fam : /[\u3040-\u30ff\u3400-\u9fff]/.test(fam) ? fam : lastName(fam);
  };
  const names = p.authors.flatMap(splitNames).map(family).filter(Boolean);
  const who = names.length > 2 ? names[0] + ' et al.' : names.join(', ');
  const clean = (v: string) => v.replace(BROKEN_LINE, '$1').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const head = [who, p.year].filter(Boolean).map((v) => clean(String(v)) + ' - ').join('');
  // file systems allow 255 bytes; a Japanese character takes three
  const size = (v: string) => new TextEncoder().encode(v).length;
  const full = clean(mainTitle(p.title) || p.fileName?.replace(/\.pdf$/i, '') || 'paper');
  const title = [...full];
  while (title.length > 1 && size(head + title.join('')) > 240) title.pop();
  let short = title.join('');
  if (/^[a-z]/i.test(full.slice(short.length))) short = short.replace(/(\s)[a-z]+$/i, '$1'); // not in the middle of a word
  return head + short.trim() + '.pdf';
}

/** save papers' PDFs to the computer (the Downloads folder, or where the browser asks); returns how many */
export async function downloadPdfs(papers: Paper[]) {
  let n = 0;
  for (const p of papers) {
    if (!p.hasFile) continue;
    const buf = await readPdf(p.id);
    if (!buf) continue;
    downloadBlob(new Blob([buf], { type: 'application/pdf' }), pdfFileName(p));
    n++;
    if (papers.length > 1) await new Promise((r) => setTimeout(r, 400)); // browsers drop downloads started all at once
  }
  return n;
}

/** Look up DOI, year, journal… online for existing papers (by DOI, otherwise by title). Returns how many were updated. */
export async function refreshMetadata(ids: string[], onProgress?: (msg: string) => void) {
  let n = 0;
  for (const [i, id] of ids.entries()) {
    const p = await db.papers.get(id);
    if (!p) continue;
    onProgress?.(t('正在获取文献信息 {i}/{n} …', { i: i + 1, n: ids.length }));
    try {
      const cr = await resolveMetadata(p);
      if (cr) {
        await updatePaper(id, cr);
        n++;
      }
    } catch {
      /* network error: skip this one */
    }
  }
  onProgress?.('');
  return n;
}
