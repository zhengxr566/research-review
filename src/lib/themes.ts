/**
 * Research themes: folders in which card networks, review tables and topic libraries lie together (e.g. all about landscape).
 * They grew out of two sets of folders, one for networks and one for topic libraries. Both are still read; folders of the same
 * name at the same place count as one theme, so nothing had to be moved. New themes are kept with the network folders.
 */
import { useLiveQuery } from 'dexie-react-hooks';
import { nanoid } from 'nanoid';
import { db, type NetFolder } from '../db';
import { askText, confirmDialog, type MenuItem } from '../store';
import { t } from '../i18n';

export type ItemKind = 'net' | 'sheet' | 'topic';
export interface Theme {
  id: string; // new things go here
  ids: string[]; // all folders it is made of
  name: string;
  path: string; // with the themes around it, e.g. 「博士论文 / 第 3 章」
  kids: Theme[];
}

export const allFolders = async (): Promise<NetFolder[]> => [...(await db.netFolders.toArray()), ...(await db.topicFolders.toArray())];

export function themeTree(folders: NetFolder[]): Theme[] {
  const known = new Set(folders.map((f) => f.id));
  const under = (parents: string[] | null, path: string): Theme[] => {
    const byName = new Map<string, NetFolder[]>();
    for (const f of folders) {
      if (parents ? !f.parentId || !parents.includes(f.parentId) : f.parentId && known.has(f.parentId)) continue;
      const n = f.name.trim();
      byName.set(n, [...(byName.get(n) ?? []), f]);
    }
    return [...byName]
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
      .map(([name, list]) => {
        const ids = list.map((f) => f.id);
        return { id: ids[0], ids, name, path: path + name, kids: under(ids, path + name + ' / ') };
      });
  };
  return under(null, '');
}
export const flatThemes = (tree: Theme[]): Theme[] => tree.flatMap((x) => [x, ...flatThemes(x.kids)]);
/** the theme a folder id belongs to; none for things outside every theme (or in one that is gone) */
export const themeOf = (tree: Theme[], folderId: string | null | undefined) => (folderId ? flatThemes(tree).find((x) => x.ids.includes(folderId)) : undefined);

export const useThemes = () => themeTree(useLiveQuery(allFolders, []) ?? []);

export async function createTheme(name: string, parentId: string | null = null) {
  const id = nanoid();
  await db.netFolders.add({ id, name: name.trim(), parentId, order: Date.now() });
  return id;
}
export async function promptNewTheme(parentId: string | null = null) {
  const n = await askText(parentId ? t('新建子主题') : t('新建研究主题'), '', t('例如：景观'));
  return n ? createTheme(n, parentId) : null;
}
const both = async (f: (table: typeof db.netFolders) => PromiseLike<unknown>) => { await f(db.netFolders); await f(db.topicFolders as unknown as typeof db.netFolders); };
export async function promptRenameTheme(x: Theme) {
  const n = await askText(t('重命名'), x.name);
  if (n) await db.transaction('rw', db.netFolders, db.topicFolders, () => both((tb) => tb.where('id').anyOf(x.ids).modify({ name: n })));
}
/** into another theme, or out of all (null). Not into itself */
export async function moveTheme(tree: Theme[], id: string, into: string | null) {
  const x = themeOf(tree, id);
  if (!x || (into && flatThemes([x]).some((k) => k.ids.includes(into)))) return;
  await db.transaction('rw', db.netFolders, db.topicFolders, () => both((tb) => tb.where('id').anyOf(x.ids).modify({ parentId: into })));
}
/** the theme and those in it go; what lies in them moves up a level, nothing is lost */
export async function deleteTheme(x: Theme) {
  const gone = flatThemes([x]).flatMap((k) => k.ids);
  await db.transaction('rw', [db.netFolders, db.topicFolders, db.questionNets, db.sheets, db.topics], async () => {
    const parent = (await allFolders()).find((f) => f.id === x.id)?.parentId ?? null;
    const inside = (r: { folderId?: string | null }) => !!r.folderId && gone.includes(r.folderId);
    await db.questionNets.filter(inside).modify({ folderId: parent });
    await db.sheets.filter(inside).modify({ folderId: parent });
    await db.topics.filter(inside).modify({ folderId: parent });
    await both((tb) => tb.bulkDelete(gone));
  });
}
export async function promptDeleteTheme(x: Theme) {
  if (await confirmDialog(t('删除研究主题'), t('删除主题「{name}」？其中的卡片网络、整理表和主题库会移到上一级，不会被删除。', { name: x.name }))) await deleteTheme(x);
}

export const fileItem = (kind: ItemKind, id: string, folderId: string | null) =>
  kind === 'net' ? db.questionNets.update(id, { folderId }) : kind === 'sheet' ? db.sheets.update(id, { folderId }) : db.topics.update(id, { folderId });

/** menu entries to put a network, table or topic library into a theme */
export function themeMenu(kind: ItemKind, id: string, current: string | null | undefined, tree: Theme[]): MenuItem[] {
  const now = themeOf(tree, current);
  return [
    { label: (now ? '　 ' : '✓ ') + t('（不归入主题）'), onClick: () => void fileItem(kind, id, null) },
    ...flatThemes(tree).map((x) => ({ label: (x === now ? '✓ ' : '　 ') + x.path, onClick: () => void fileItem(kind, id, x.id) })),
    { label: t('＋ 新建研究主题…'), onClick: async () => { const n = await promptNewTheme(); if (n) await fileItem(kind, id, n); } },
  ];
}
