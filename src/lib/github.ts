/**
 * Minimal GitHub API client for syncing the library to a private repository.
 * Data: data/<table>/<shard>.json (one JSON object per shard, record id → record).
 * PDFs: pdfs/<paper id>.pdf. Every sync is one commit made with the Git Data API.
 */
import { create } from 'zustand';

export interface GhConfig {
  token: string;
  repo: string; // owner/name
  branch: string;
}

const CFG = 'rr.gh';
export function getGhConfig(): GhConfig | null {
  try {
    const c = JSON.parse(localStorage.getItem(CFG) || 'null');
    return c?.token && c?.repo ? { branch: 'main', ...c } : null;
  } catch {
    return null;
  }
}
export function setGhConfig(c: GhConfig | null) {
  if (c) localStorage.setItem(CFG, JSON.stringify(c));
  else localStorage.removeItem(CFG);
}

// ---------- sync status (shown in the top bar) ----------
export type SyncState = 'off' | 'syncing' | 'ok' | 'offline' | 'error';
interface SyncInfo {
  state: SyncState;
  msg: string;
  last: number;
  uploads: number;
}
export const useSync = create<SyncInfo & { set: (s: Partial<SyncInfo>) => void }>((set) => ({
  state: 'off',
  msg: '',
  last: 0,
  uploads: 0,
  set: (s) => set(s),
}));

// ---------- API ----------
export class GhError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const API = { base: (import.meta.env.VITE_GH_API as string | undefined) || 'https://api.github.com' }; // VITE_GH_API: local test server only

async function gh(c: GhConfig, path: string, init: RequestInit & { raw?: boolean } = {}) {
  const res = await fetch(API.base + path, {
    ...init,
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + c.token,
      Accept: init.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  if (!res.ok) {
    let msg = res.statusText;
    try {
      msg = (await res.json()).message || msg;
    } catch {
      /* ignore */
    }
    throw new GhError(res.status, msg);
  }
  if (init.raw) return res;
  return res.status === 204 ? null : res.json();
}

const r = (c: GhConfig) => '/repos/' + c.repo;

/** check the token and the repository; returns a readable problem or null */
/** the repository's size in bytes as GitHub reports it (updated by GitHub with some delay) */
export async function repoSize(c: GhConfig): Promise<number | null> {
  try {
    const info = await gh(c, r(c));
    return typeof info.size === 'number' ? info.size * 1024 : null;
  } catch {
    return null;
  }
}

export async function checkRepo(c: GhConfig): Promise<string | null> {
  try {
    const info = await gh(c, r(c));
    if (!info.permissions?.push) return 'no-write';
    if (!info.private) return 'public';
    return null;
  } catch (e) {
    if (e instanceof GhError && (e.status === 401 || e.status === 403)) return 'token';
    if (e instanceof GhError && e.status === 404) return 'repo';
    return (e as Error).message;
  }
}

/** commit sha of the branch head, or null when the repository has no commits yet */
export async function getHead(c: GhConfig): Promise<string | null> {
  try {
    const ref = await gh(c, `${r(c)}/git/ref/heads/${c.branch}`);
    return ref.object.sha;
  } catch (e) {
    if (e instanceof GhError && (e.status === 409 || e.status === 404)) return null; // empty repository / no branch
    throw e;
  }
}

/** create the first commit of an empty repository */
export async function initRepo(c: GhConfig) {
  const text = '# ResearchReview data\n\nSynced by the ResearchReview app. Do not edit by hand.\n';
  await gh(c, `${r(c)}/contents/README.md`, { method: 'PUT', body: JSON.stringify({ message: 'Initialise ResearchReview data', content: btoa(text), branch: c.branch }) });
}

/** path → blob sha of every file at a commit */
export async function getTree(c: GhConfig, commitSha: string): Promise<Record<string, string>> {
  const commit = await gh(c, `${r(c)}/git/commits/${commitSha}`);
  const tree = await gh(c, `${r(c)}/git/trees/${commit.tree.sha}?recursive=1`);
  const out: Record<string, string> = {};
  for (const e of tree.tree) if (e.type === 'blob') out[e.path] = e.sha;
  return out;
}

export async function getBlobText(c: GhConfig, sha: string): Promise<string> {
  const res = (await gh(c, `${r(c)}/git/blobs/${sha}`, { raw: true })) as Response;
  return await res.text();
}

export async function getBlobBytes(c: GhConfig, sha: string): Promise<Blob> {
  const res = (await gh(c, `${r(c)}/git/blobs/${sha}`, { raw: true })) as Response;
  return await res.blob();
}

async function toBase64(b: Blob): Promise<string> {
  const url: string = await new Promise((ok, fail) => {
    const fr = new FileReader();
    fr.onload = () => ok(fr.result as string);
    fr.onerror = () => fail(fr.error);
    fr.readAsDataURL(b);
  });
  return url.slice(url.indexOf(',') + 1);
}

export async function createBlob(c: GhConfig, content: string | Blob): Promise<string> {
  const body = typeof content === 'string' ? { content, encoding: 'utf-8' } : { content: await toBase64(content), encoding: 'base64' };
  const res = await gh(c, `${r(c)}/git/blobs`, { method: 'POST', body: JSON.stringify(body) });
  return res.sha;
}

/** one commit on top of `parent` changing `files` (sha null = delete); returns the new commit sha, or null if someone else moved the branch */
export async function commitFiles(c: GhConfig, parent: string, files: { path: string; sha: string | null }[], message: string): Promise<string | null> {
  const base = await gh(c, `${r(c)}/git/commits/${parent}`);
  const tree = await gh(c, `${r(c)}/git/trees`, {
    method: 'POST',
    body: JSON.stringify({ base_tree: base.tree.sha, tree: files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', sha: f.sha })) }),
  });
  const commit = await gh(c, `${r(c)}/git/commits`, { method: 'POST', body: JSON.stringify({ message, tree: tree.sha, parents: [parent] }) });
  try {
    await gh(c, `${r(c)}/git/refs/heads/${c.branch}`, { method: 'PATCH', body: JSON.stringify({ sha: commit.sha, force: false }) });
  } catch (e) {
    if (e instanceof GhError && (e.status === 422 || e.status === 409)) return null; // not a fast-forward: another device pushed first
    throw e;
  }
  return commit.sha;
}
