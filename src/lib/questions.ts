/** Research-question network: questions (with sub-questions) and the papers attached to them. */
import { nanoid } from 'nanoid';
import { db, type NetFolder, type QuestionLink, type QuestionRole, type ResearchQuestion } from '../db';
import { t } from '../i18n';
import { MAPS, type MapKind } from './mapList';
import { askForm, askText, confirmDialog, useStore } from '../store';

export const ROLES: QuestionRole[] = ['raises', 'supports', 'refutes', 'method', 'background', 'related'];

export const ROLE_COLOR: Record<QuestionRole, string> = {
  raises: '#d97706',
  supports: '#1f8a5b',
  refutes: '#dc2626',
  method: '#2563eb',
  background: '#71717a',
  related: '#8b5cf6',
};

export function roleLabel(r: QuestionRole) {
  return {
    raises: t('提出问题'),
    supports: t('支持'),
    refutes: t('反驳 / 质疑'),
    method: t('方法'),
    background: t('背景'),
    related: t('相关'),
  }[r];
}

export const DEFAULT_NET = 'default';
/** network a question belongs to (questions made before networks existed belong to 'default') */
export const netOf = (q: ResearchQuestion) => q.networkId || DEFAULT_NET;

/** the network used last (for new questions made outside the network view) */
export const lastNet = () => localStorage.getItem('rr.qNet') || DEFAULT_NET;
export const setLastNet = (id: string) => localStorage.setItem('rr.qNet', id);

/** make sure at least one network exists */
export async function ensureNets() {
  if ((await db.questionNets.count()) === 0) await db.questionNets.put({ id: DEFAULT_NET, name: t('我的卡片网络'), order: 0, createdAt: Date.now() });
}

export async function createNet(name: string, folderId: string | null = null, map?: MapKind) {
  const id = nanoid();
  await db.questionNets.add({ id, name: name.trim(), order: Date.now(), createdAt: Date.now(), folderId, ...(map ? { map } : {}) });
  return id;
}

// ---- folders for card networks ----
export async function createNetFolder(name: string, parentId: string | null = null) {
  const id = nanoid();
  await db.netFolders.add({ id, name: name.trim(), parentId, order: Date.now() });
  return id;
}
/** delete a folder and its sub-folders; the networks in them move up a level, nothing is lost */
export async function deleteNetFolder(id: string) {
  const all = await db.netFolders.toArray();
  const parent = all.find((f) => f.id === id)?.parentId ?? null;
  const gone = new Set([id]);
  for (let changed = true; changed; ) {
    changed = false;
    for (const f of all) if (f.parentId && gone.has(f.parentId) && !gone.has(f.id)) (gone.add(f.id), (changed = true));
  }
  await db.transaction('rw', db.netFolders, db.questionNets, async () => {
    await db.netFolders.bulkDelete([...gone]);
    await db.questionNets.filter((n) => !!n.folderId && gone.has(n.folderId)).modify({ folderId: parent });
  });
}
/** a folder's name with its parents, e.g. 「博士論文 / 第 3 章」 */
export function netFolderPath(folders: NetFolder[], id: string | null | undefined): string {
  const f = folders.find((x) => x.id === id);
  return f ? (f.parentId ? netFolderPath(folders, f.parentId) + ' / ' : '') + f.name : '';
}
/** menu entries to file a network into a folder */
export function moveNetMenu(netId: string, current: string | null | undefined, folders: NetFolder[]) {
  return [
    { label: (current ? '　 ' : '✓ ') + t('（顶层）'), onClick: () => void db.questionNets.update(netId, { folderId: null }) },
    ...[...folders]
      .sort((a, b) => netFolderPath(folders, a.id).localeCompare(netFolderPath(folders, b.id)))
      .map((f) => ({ label: (current === f.id ? '✓ ' : '　 ') + netFolderPath(folders, f.id), onClick: () => void db.questionNets.update(netId, { folderId: f.id }) })),
  ];
}

/** delete a network (a whiteboard); its cards stay in the card dataset */
export async function deleteNet(id: string) {
  await db.transaction('rw', [db.questionNets, db.boardCards, db.boardEdges], async () => {
    await db.boardCards.where('netId').equals(id).delete();
    await db.boardEdges.where('netId').equals(id).delete();
    await db.questionNets.delete(id);
  });
}

/** move a question and its sub-questions to another network (it becomes a top-level question there) */
export async function moveToNet(id: string, networkId: string) {
  const all = await db.questions.toArray();
  const ids = [id];
  for (let i = 0; i < ids.length; i++) all.filter((q) => q.parentId === ids[i]).forEach((q) => ids.push(q.id));
  await db.transaction('rw', db.questions, async () => {
    for (const qid of ids) await db.questions.update(qid, qid === id ? { networkId, parentId: null } : { networkId });
  });
}

/** ask for a name and a kind (whiteboard or map) and create a network; it becomes the current one */
export async function promptNewNet(folderId: string | null = null) {
  const r = await askForm(t('新建卡片网络'), [
    { key: 'name', label: t('名称'), placeholder: t('例如：街路景观研究 / 博士论文第 3 章') },
    { key: 'kind', label: t('形式'), type: 'select', value: '', options: [{ value: '', label: t('白板（自由摆放卡片）') }, ...Object.entries(MAPS).map(([value, label]) => ({ value, label: t(label) }))] },
  ]);
  if (!r) return null;
  const map = (r.kind || undefined) as MapKind | undefined;
  const name = r.name.trim() || (map ? t(MAPS[map]) : '');
  if (!name) return null;
  const id = await createNet(name, folderId, map);
  useStore.getState().setQNet(id);
  return id;
}

export async function promptRenameNet(id: string, name: string) {
  const v = await askText(t('重命名卡片网络'), name);
  if (v?.trim()) await db.questionNets.update(id, { name: v.trim() });
}

/** delete after confirmation; switches to another network if it was the current one */
export async function promptDeleteNet(id: string, name: string) {
  const nets = (await db.questionNets.toArray()).sort((a, b) => a.order - b.order);
  if (nets.length < 2) return;
  if (!(await confirmDialog(t('删除卡片网络'), t('删除网络「{name}」？其中的卡片仍保留在卡片数据集里。', { name })))) return;
  await deleteNet(id);
  const st = useStore.getState();
  st.closeTab('net:' + id); // its neighbour comes to the front
  if (useStore.getState().qNet === id) st.setQNet(nets.find((x) => x.id !== id)!.id);
}

export async function createQuestion(text: string, parentId: string | null = null, networkId?: string) {
  const id = nanoid();
  const parent = parentId ? await db.questions.get(parentId) : undefined;
  const net = parent ? netOf(parent) : networkId || lastNet();
  await db.questions.add({ id, text: text.trim(), parentId, note: '', createdAt: Date.now(), order: Date.now(), networkId: net });
  return id;
}

export async function updateQuestion(id: string, changes: Partial<ResearchQuestion>) {
  await db.questions.update(id, changes);
}

/** delete a question; its sub-questions move up one level, its paper links are removed */
export async function deleteQuestion(id: string) {
  const q = await db.questions.get(id);
  if (!q) return;
  const ref = 'q:' + id;
  await db.transaction('rw', [db.questions, db.questionLinks, db.boardCards, db.boardEdges], async () => {
    await db.boardCards.where('netId').equals(netOf(q)).filter((c) => c.ref === ref).delete();
    await db.boardEdges.where('netId').equals(netOf(q)).filter((e) => e.from === ref || e.to === ref).delete();
    await db.questions.where('parentId').equals(id).modify({ parentId: q.parentId });
    await db.questionLinks.where('questionId').equals(id).delete();
    await db.questions.delete(id);
  });
}

/** attach a paper to a question (updates the existing link if the paper is already there) */
export async function linkPaper(questionId: string, paperId: string, role: QuestionRole, finding = '', page?: number) {
  const existing = await db.questionLinks.where('paperId').equals(paperId).filter((l) => l.questionId === questionId).first();
  if (existing) {
    await db.questionLinks.update(existing.id, { role, finding: finding || existing.finding, page: page ?? existing.page });
    return existing.id;
  }
  const id = nanoid();
  await db.questionLinks.add({ id, questionId, paperId, role, finding, page, createdAt: Date.now() });
  return id;
}

export async function updateLink(id: string, changes: Partial<QuestionLink>) {
  await db.questionLinks.update(id, changes);
}

export async function unlink(id: string) {
  await db.questionLinks.delete(id);
}

/** would making `parentId` the parent of `id` create a loop? */
export function wouldLoop(questions: ResearchQuestion[], id: string, parentId: string | null) {
  let cur = parentId;
  while (cur) {
    if (cur === id) return true;
    cur = questions.find((q) => q.id === cur)?.parentId ?? null;
  }
  return false;
}

/** questions in tree order, with depth */
export function questionTree(questions: ResearchQuestion[], parentId: string | null = null, depth = 0): { q: ResearchQuestion; depth: number }[] {
  return questions
    .filter((q) => q.parentId === parentId)
    .sort((a, b) => a.order - b.order)
    .flatMap((q) => [{ q, depth }, ...questionTree(questions, q.id, depth + 1)]);
}
