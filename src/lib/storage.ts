/**
 * Storage layer.
 * - Desktop app: the local library folder is the source of truth (one JSON file per record,
 *   PDFs as real files). IndexedDB is a cache rebuilt from the folder at every start, and every
 *   database write is mirrored to the folder.
 * - Web version: everything lives in IndexedDB. When GitHub sync is set up, the data is also kept in a
 *   private GitHub repository (see github.ts), so several devices share one library.
 */
import { db, setMutationListener, type MutationEvent } from '../db';
import { checkRepo, repoSize, commitFiles, createBlob, getBlobBytes, getBlobText, getGhConfig, getHead, getTree, initRepo, setGhConfig, useSync, type GhConfig } from './github';

interface DesktopLib {
  info(): Promise<{ dir: string }>;
  usage?(): Promise<{ sizes: Record<string, number>; free: number | null; total: number | null }>;
  loadAll(): Promise<Record<string, unknown[]> & { pdfs: string[] }>;
  apply(ops: { table: string; id: string; data: unknown | null }[]): Promise<boolean>;
  readPdf(id: string): Promise<Uint8Array | null>;
  writePdf(id: string, bytes: Uint8Array): Promise<boolean>;
  deletePdf(id: string): Promise<boolean>;
  showPdf(id: string): Promise<void>;
  openDir(): Promise<void>;
  changeDir(): Promise<boolean>;
  onFlush(cb: () => void): void;
  flushed(): void;
}

const lib: DesktopLib | undefined = (window as unknown as { desktop?: { lib?: DesktopLib } }).desktop?.lib;
export const isDesktop = !!lib;
export const isWeb = !lib;

export const MIRRORED_TABLES = ['papers', 'collections', 'annotations', 'topicFolders', 'topics', 'topicItems', 'topicDocs', 'recommendations', 'questions', 'questionLinks', 'questionNets', 'boardCards', 'boardEdges', 'cards', 'cardLinks', 'cardTypes', 'ocrPages', 'netFolders', 'cardImages', 'sheets', 'sheetRows'] as const;
const PK: Record<string, string> = Object.fromEntries(MIRRORED_TABLES.map((t) => [t, 'id']));

// =====================================================================================
// Desktop: mirror every write to the library folder
// =====================================================================================
const pending = new Map<string, { table: string; id: string; data: unknown | null }>();
const diskKeys = new Map<string, Set<string>>();
let timer: number | undefined;
let writing: Promise<unknown> = Promise.resolve();
let suspended = false;

function queue(table: string, id: string, data: unknown | null) {
  pending.set(table + '/' + id, { table, id, data });
  const set = diskKeys.get(table) ?? new Set<string>();
  if (data === null) set.delete(id);
  else set.add(id);
  diskKeys.set(table, set);
  window.clearTimeout(timer);
  timer = window.setTimeout(flush, 150);
}

export function flush(): Promise<unknown> {
  window.clearTimeout(timer);
  if (!lib || !pending.size) return writing;
  const ops = [...pending.values()];
  pending.clear();
  writing = writing.then(() => lib.apply(ops)).catch((e) => {
    console.error('Failed to save to library folder', e);
    // put them back so the next flush retries
    for (const op of ops) if (!pending.has(op.table + '/' + op.id)) pending.set(op.table + '/' + op.id, op);
    saveErrorListener?.(String(e?.message ?? e));
  });
  return writing;
}

let saveErrorListener: ((msg: string) => void) | null = null;
export function onSaveError(fn: (msg: string) => void) {
  saveErrorListener = fn;
}

async function resyncTable(table: string) {
  // a range delete happened (e.g. clear()): delete records that no longer exist
  const keys = new Set((await db.table(table).toCollection().primaryKeys()) as string[]);
  for (const id of [...(diskKeys.get(table) ?? [])]) if (!keys.has(id)) queue(table, id, null);
}

function onDesktopMutation(e: MutationEvent) {
  if (suspended || !(e.table in PK)) return;
  if (e.type === 'put') {
    for (const v of e.values) {
      const id = v[PK[e.table]] as string;
      if (id) queue(e.table, id, JSON.parse(JSON.stringify(v)));
    }
  } else if (e.type === 'delete') {
    for (const id of e.keys) queue(e.table, String(id), null);
  } else {
    resyncTable(e.table);
  }
}

export async function initStorage(onProgress?: (msg: string) => void) {
  if (!lib) return initWeb(onProgress);
  const disk = await lib.loadAll();
  const { dir } = await lib.info();
  const diskEmpty = MIRRORED_TABLES.every((t) => !(disk[t] ?? []).length) && !disk.pdfs.length;
  // the cache has never been tied to a folder → it holds data from the earlier (browser-database) version
  const legacyCache = !localStorage.getItem('rr.cacheOwner');

  if (diskEmpty && legacyCache && (await db.papers.count()) > 0) {
    // first launch of the folder-based version: move existing data out of the browser database
    onProgress?.('migrate');
    for (const t of MIRRORED_TABLES) {
      const rows = (await db.table(t).toArray()) as Record<string, unknown>[];
      const ops = rows.map((r) => ({ table: t, id: String(r.id), data: r }));
      for (let i = 0; i < ops.length; i += 200) await lib.apply(ops.slice(i, i + 200));
    }
    const files = await db.files.toArray();
    for (const f of files) await lib.writePdf(f.paperId, new Uint8Array(await f.data.arrayBuffer()));
    await db.files.clear();
    for (const t of MIRRORED_TABLES) diskKeys.set(t, new Set(((await db.table(t).toCollection().primaryKeys()) as string[]).map(String)));
  } else {
    // rebuild the cache from the folder (the folder wins)
    suspended = true;
    try {
      await db.transaction('rw', db.tables, async () => {
        for (const t of MIRRORED_TABLES) {
          await db.table(t).clear();
          await db.table(t).bulkPut(disk[t] ?? []);
        }
        await db.files.clear();
      });
    } finally {
      suspended = false;
    }
    for (const t of MIRRORED_TABLES) diskKeys.set(t, new Set((disk[t] as { id: string }[]).map((r) => String(r.id))));
  }

  localStorage.setItem('rr.cacheOwner', dir);
  setMutationListener(onDesktopMutation);
  lib.onFlush(async () => {
    await flush();
    await writing;
    lib.flushed();
  });
  window.addEventListener('beforeunload', () => {
    flush();
  });
}

// =====================================================================================
// Web: GitHub sync
// =====================================================================================
// records are grouped into shard files so a change re-uploads only a small file
// pictures are large: many small shards, so adding one never re-sends the others
const SHARDS: Record<string, number> = { papers: 16, annotations: 4, topicItems: 4, cards: 4, cardLinks: 2, cardImages: 256, sheetRows: 4 };
function shardOf(table: string, id: string) {
  const n = SHARDS[table] ?? 1;
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0) % n;
}
const shardPath = (table: string, shard: number) => `data/${table}/${shard}.json`;
const pdfPath = (id: string) => `pdfs/${id}.pdf`;

/** JSON with sorted keys, to compare records regardless of key order */
const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));

function serializeShard(rows: Record<string, unknown>[]) {
  const sorted = [...rows].sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
  return '{\n' + sorted.map((r) => JSON.stringify(String(r.id)) + ': ' + JSON.stringify(r)).join(',\n') + '\n}\n';
}

// ---- persisted sync state (per device) ----
const K = { head: 'rr.ghHead', tree: 'rr.ghTree', dirty: 'rr.ghDirty', up: 'rr.pdfUploads', del: 'rr.pdfDeletes', owner: 'rr.cacheOwner', big: 'rr.pdfTooBig' };
/** GitHub refuses files of 100 MB and more: such PDFs stay on this device only */
export const GH_FILE_LIMIT = 100 * 1024 * 1024;
/** PDFs kept on this device only because they are too large for GitHub */
export const tooBigPdfs = (): string[] => loadJson(K.big, []);
const loadJson = <T,>(k: string, d: T): T => {
  try {
    return JSON.parse(localStorage.getItem(k) || 'null') ?? d;
  } catch {
    return d;
  }
};
let head: string | null = localStorage.getItem(K.head);
let tree: Record<string, string> = loadJson(K.tree, {});
/** records changed here and not yet pushed: "table/id" → change counter */
const dirty = new Map<string, number>(Object.entries(loadJson<Record<string, number>>(K.dirty, {})));
let changeNo = Math.max(0, ...dirty.values());
const saveState = () => {
  if (head) localStorage.setItem(K.head, head);
  else localStorage.removeItem(K.head);
  localStorage.setItem(K.tree, JSON.stringify(tree));
};
const saveDirty = () => localStorage.setItem(K.dirty, JSON.stringify(Object.fromEntries(dirty)));
const pdfUploads = (): string[] => loadJson(K.up, []);
const pdfDeletes = (): string[] => loadJson(K.del, []);
const setList = (k: string, ids: string[]) => {
  localStorage.setItem(k, JSON.stringify([...new Set(ids)]));
  useSync.getState().set({ uploads: pdfUploads().length });
};

let cfg: GhConfig | null = null;
export const syncConfigured = () => !!cfg;

function markDirty(key: string) {
  dirty.set(key, ++changeNo);
  saveDirty();
  scheduleSync(2500);
}

// writes that come from GitHub must not be marked as local changes: remember exactly what was applied
const applying = new Map<string, string | null>();

function onWebMutation(e: MutationEvent) {
  if (!cfg || !(e.table in PK)) return;
  if (e.type === 'put') {
    for (const v of e.values) {
      const id = v[PK[e.table]] as string;
      if (!id) continue;
      const k = e.table + '/' + id;
      if (applying.has(k) && applying.get(k) === JSON.stringify(v)) {
        applying.delete(k);
        continue;
      }
      markDirty(k);
    }
  } else if (e.type === 'delete') {
    for (const id of e.keys) {
      const k = e.table + '/' + id;
      if (applying.has(k) && applying.get(k) === null) {
        applying.delete(k);
        continue;
      }
      markDirty(k);
    }
  } else {
    // a whole table was cleared: every shard of it must be rewritten
    for (let s = 0; s < (SHARDS[e.table] ?? 1); s++) markDirty(`${e.table}/__shard${s}`);
  }
}

const shardOfKey = (key: string) => {
  const [table, id] = [key.slice(0, key.indexOf('/')), key.slice(key.indexOf('/') + 1)];
  const m = /^__shard(\d+)$/.exec(id);
  return { table, shard: m ? +m[1] : shardOf(table, id) };
};

/** bring the local cache up to the remote commit `to` */
async function pullTo(c: GhConfig, to: string) {
  const remote = await getTree(c, to);
  const changed = new Set<string>();
  for (const [p, sha] of Object.entries(remote)) if (p.startsWith('data/') && tree[p] !== sha) changed.add(p);
  for (const p of Object.keys(tree)) if (p.startsWith('data/') && !(p in remote)) changed.add(p);

  for (const p of changed) {
    const m = /^data\/([^/]+)\/(\d+)\.json$/.exec(p);
    if (!m || !(m[1] in PK)) continue;
    const [table, shard] = [m[1], +m[2]];
    const map: Record<string, Record<string, unknown>> = remote[p] ? JSON.parse(await getBlobText(c, remote[p])) : {};
    const local = ((await db.table(table).toArray()) as Record<string, unknown>[]).filter((r) => shardOf(table, String(r.id)) === shard);
    const isDirty = (id: string) => dirty.has(table + '/' + id);
    const puts: Record<string, unknown>[] = [];
    const dels: string[] = [];
    const localById = new Map(local.map((r) => [String(r.id), r]));
    for (const [id, rec] of Object.entries(map)) {
      if (isDirty(id)) continue;
      const l = localById.get(id);
      if (!l || stable(l) !== stable(rec)) puts.push(rec);
    }
    for (const id of localById.keys()) if (!(id in map) && !isDirty(id)) dels.push(id);
    if (!puts.length && !dels.length) continue;
    for (const v of puts) applying.set(table + '/' + v.id, JSON.stringify(v));
    for (const id of dels) applying.set(table + '/' + id, null);
    try {
      await db.transaction('rw', db.table(table), async () => {
        if (puts.length) await db.table(table).bulkPut(puts);
        if (dels.length) await db.table(table).bulkDelete(dels);
      });
    } finally {
      for (const v of puts) applying.delete(table + '/' + v.id);
      for (const id of dels) applying.delete(table + '/' + id);
    }
  }
  // PDFs removed on another device: drop the local copy
  for (const p of Object.keys(tree)) if (p.startsWith('pdfs/') && !(p in remote)) await db.files.delete(p.slice(5, -4));
  tree = remote;
  head = to;
  saveState();
}

/** upload local changes as one commit; retries on top of other devices' commits */
async function push(c: GhConfig) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const snap = new Map(dirty);
    const ups = pdfUploads();
    const dels = pdfDeletes();
    if (!snap.size && !ups.length && !dels.length) return;
    const files: { path: string; sha: string | null }[] = [];

    const shards = new Map<string, { table: string; shard: number }>();
    for (const key of snap.keys()) {
      const s = shardOfKey(key);
      if (s.table in PK) shards.set(shardPath(s.table, s.shard), s);
    }
    const byTable = new Map<string, Record<string, unknown>[]>();
    for (const [path, { table, shard }] of shards) {
      if (!byTable.has(table)) byTable.set(table, (await db.table(table).toArray()) as Record<string, unknown>[]);
      const rows = byTable.get(table)!.filter((r) => shardOf(table, String(r.id)) === shard);
      if (rows.length) files.push({ path, sha: await createBlob(c, serializeShard(rows)) });
      else if (tree[path]) files.push({ path, sha: null });
    }
    // PDFs: a few per commit so one sync never takes too long
    let bytes = 0;
    const sentUps: string[] = [];
    for (const id of ups) {
      if (bytes > 30e6) break;
      const f = await db.files.get(id);
      if (f && f.data.size >= GH_FILE_LIMIT) {
        // too large for GitHub: skip it instead of failing the whole sync
        setList(K.big, [...tooBigPdfs(), id]);
      } else if (f) {
        files.push({ path: pdfPath(id), sha: await createBlob(c, f.data) });
        bytes += f.data.size;
      }
      sentUps.push(id);
    }
    for (const id of dels) if (tree[pdfPath(id)]) files.push({ path: pdfPath(id), sha: null });

    if (files.length) {
      const n = snap.size;
      const msg = [n && `${n} change${n > 1 ? 's' : ''}`, sentUps.length && `${sentUps.length} PDF`].filter(Boolean).join(', ') || 'sync';
      const next = await commitFiles(c, head!, files, msg);
      if (!next) {
        // another device pushed first: take its changes, then try again
        const h = await getHead(c);
        if (h) await pullTo(c, h);
        continue;
      }
      for (const f of files) {
        if (f.sha) tree[f.path] = f.sha;
        else delete tree[f.path];
      }
      head = next;
      saveState();
    }
    for (const [k, v] of snap) if (dirty.get(k) === v) dirty.delete(k); // keep records edited again meanwhile
    saveDirty();
    setList(K.up, pdfUploads().filter((x) => !sentUps.includes(x)));
    setList(K.del, pdfDeletes().filter((x) => !dels.includes(x)));
    if (!dirty.size && !pdfUploads().length) return;
  }
}

let running: Promise<void> | null = null;
let again = false;
let syncTimer: number | undefined;
function scheduleSync(ms: number) {
  window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(() => syncNow(), ms);
}

/** pull what other devices changed, then push local changes */
export function syncNow(): Promise<void> {
  const c = cfg;
  if (!c) return Promise.resolve();
  window.clearTimeout(syncTimer);
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    const st = useSync.getState();
    st.set({ state: 'syncing' });
    try {
      do {
        again = false;
        let h = await getHead(c);
        if (!h) {
          await initRepo(c);
          h = await getHead(c);
        }
        if (h && h !== head) await pullTo(c, h);
        await push(c);
      } while (again);
      st.set({ state: 'ok', msg: '', last: Date.now() });
    } catch (e) {
      console.error('Sync failed', e);
      st.set({ state: navigator.onLine ? 'error' : 'offline', msg: String((e as Error)?.message ?? e) });
      scheduleSync(30000);
    }
  })().finally(() => (running = null));
  return running;
}

/** changes made here that are not on GitHub yet */
export const unsyncedCount = () => dirty.size + pdfUploads().length;

async function startSync(c: GhConfig) {
  cfg = c;
  setMutationListener(onWebMutation);
  useSync.getState().set({ uploads: pdfUploads().length });
  await syncNow();
}

let listenersOn = false;
function addSyncListeners() {
  if (listenersOn) return;
  listenersOn = true;
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && syncNow());
  window.addEventListener('online', () => syncNow());
  window.setInterval(() => document.visibilityState === 'visible' && syncNow(), 60000);
  window.addEventListener('beforeunload', (e) => {
    if (cfg && unsyncedCount()) {
      syncNow();
      e.preventDefault(); // unsynced changes: ask before leaving
    }
  });
}

async function initWeb(onProgress?: (msg: string) => void) {
  const c = getGhConfig();
  if (!c) return;
  addSyncListeners();
  const first = !head;
  if (first) onProgress?.('download'); // first sync on this device: wait for the data
  const p = startSync(c);
  if (first) await p;
}

const tablesEmpty = async () => {
  for (const t of MIRRORED_TABLES) if ((await db.table(t).count()) > 0) return false;
  return true;
};

/**
 * Connect this device to a repository.
 * `decide` is asked when both this device and the repository already hold data:
 * true = keep both (this device's records are uploaded too), false = replace this device's data, null = cancel.
 */
export async function connectGitHub(c: GhConfig, decide: () => Promise<boolean | null>): Promise<string | null> {
  const problem = await checkRepo(c);
  if (problem) return problem;
  let h = await getHead(c);
  if (!h) {
    await initRepo(c);
    h = await getHead(c);
  }
  const remote = h ? await getTree(c, h) : {};
  const remoteHasData = Object.keys(remote).some((p) => p.startsWith('data/'));
  const localHasData = !(await tablesEmpty());
  let upload = !remoteHasData && localHasData;
  if (remoteHasData && localHasData) {
    const merge = await decide();
    if (merge === null) return 'cancelled';
    upload = merge;
    if (!merge) {
      setMutationListener(null);
      await db.transaction('rw', db.tables, async () => {
        for (const t of db.tables) await t.clear();
      });
    }
  }
  // start from an empty view of the repository so everything is compared once
  setMutationListener(null);
  head = null;
  tree = {};
  dirty.clear();
  if (upload) {
    for (const t of MIRRORED_TABLES) for (const id of (await db.table(t).toCollection().primaryKeys()) as string[]) dirty.set(t + '/' + id, ++changeNo);
    setList(K.up, (await db.files.toCollection().primaryKeys()) as string[]);
  } else setList(K.up, []);
  setList(K.del, []);
  saveDirty();
  saveState();
  setGhConfig(c);
  localStorage.setItem(K.owner, 'gh:' + c.repo);
  addSyncListeners();
  await startSync(c);
  return null;
}

/** stop syncing; the data stays on this device */
export async function disconnectGitHub() {
  cfg = null;
  setMutationListener(null);
  setGhConfig(null);
  head = null;
  tree = {};
  dirty.clear();
  saveDirty();
  saveState();
  localStorage.removeItem(K.owner);
  setList(K.up, []);
  setList(K.del, []);
  useSync.getState().set({ state: 'off', msg: '', last: 0 });
}

// ---------- PDFs ----------
export async function savePdf(paperId: string, data: ArrayBuffer) {
  if (lib) return void (await lib.writePdf(paperId, new Uint8Array(data)));
  await db.files.put({ paperId, data: new Blob([data], { type: 'application/pdf' }) });
  if (cfg && data.byteLength >= GH_FILE_LIMIT) {
    // GitHub cannot take it: keep it here only, and say so
    setList(K.big, [...tooBigPdfs(), paperId]);
    window.dispatchEvent(new CustomEvent('rr-pdf-too-big', { detail: { paperId, size: data.byteLength } }));
  } else if (cfg) {
    setList(K.up, [...pdfUploads(), paperId]);
    setList(K.del, pdfDeletes().filter((x) => x !== paperId));
    scheduleSync(2500);
  }
}

export async function readPdf(paperId: string): Promise<ArrayBuffer | null> {
  if (lib) {
    const b = await lib.readPdf(paperId);
    if (!b) return null;
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  }
  const f = await db.files.get(paperId);
  if (f) return await f.data.arrayBuffer();
  if (!cfg) return null;
  // not on this device yet: download it from GitHub once and keep it
  let sha = tree[pdfPath(paperId)];
  if (!sha) {
    await syncNow();
    sha = tree[pdfPath(paperId)];
  }
  if (!sha) return null;
  const blob = await getBlobBytes(cfg, sha);
  await db.files.put({ paperId, data: new Blob([blob], { type: 'application/pdf' }) });
  return await blob.arrayBuffer();
}

export async function deletePdfs(ids: string[]) {
  if (lib) for (const id of ids) await lib.deletePdf(id);
  else {
    await db.files.bulkDelete(ids);
    setList(K.big, tooBigPdfs().filter((x) => !ids.includes(x)));
    if (cfg) {
      setList(K.up, pdfUploads().filter((x) => !ids.includes(x)));
      setList(K.del, [...pdfDeletes(), ...ids]);
      scheduleSync(2500);
    }
  }
}

export async function allPdfIds(): Promise<string[]> {
  if (lib || cfg) return (await db.papers.toArray()).filter((p) => p.hasFile).map((p) => p.id);
  return (await db.files.toCollection().primaryKeys()) as string[];
}

/** how much room the library takes and has: browser storage or the desktop disk, the PDFs, the GitHub repository */
export async function storageUsage() {
  const sizes = new Map<string, number>();
  let used: number | null = null;
  let quota: number | null = null;
  let persisted: boolean | null = null;
  if (lib?.usage) {
    const u = await lib.usage();
    for (const [id, n] of Object.entries(u.sizes)) sizes.set(id, n);
    used = u.total !== null && u.free !== null ? u.total - u.free : null;
    quota = u.total;
  } else if (!lib) {
    await db.files.each((f) => void sizes.set(f.paperId, f.data.size));
    const est = await navigator.storage?.estimate?.().catch(() => null);
    // the browser's figure lags behind recent writes; it is never less than the PDFs themselves
    const pdfs = [...sizes.values()].reduce((x, y) => x + y, 0);
    used = est?.usage != null ? Math.max(est.usage, pdfs) : null;
    quota = est?.quota ?? null;
    persisted = (await navigator.storage?.persisted?.().catch(() => null)) ?? null;
  }
  const repo = cfg ? await repoSize(cfg) : null;
  return { desktop: !!lib, sizes, used, quota, persisted, repo, synced: !!cfg, tooBig: tooBigPdfs() };
}

export const libraryFolder = {
  info: () => lib?.info(),
  open: () => lib?.openDir(),
  change: () => lib?.changeDir(),
  showPdf: (id: string) => lib?.showPdf(id),
};
