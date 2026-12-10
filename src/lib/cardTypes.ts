/** User-defined card types (the columns of a card network). 'source' is the type used for library papers. */
import { liveQuery } from 'dexie';
import { nanoid } from 'nanoid';
import { create } from 'zustand';
import { db, type CardType } from '../db';
import { t } from '../i18n';

export const TYPE_COLORS = ['#3f9d5d', '#4a74c9', '#c08a2e', '#8a5cc9', '#c94a4a', '#2f9aa0', '#71717a'];

export const useCardTypes = create<{ types: CardType[] }>(() => ({ types: [] }));
export const kinds = () => useCardTypes.getState().types.map((x) => x.id);
export const typeOf = (id: string): CardType =>
  useCardTypes.getState().types.find((x) => x.id === id) ?? { id, name: fallbackName(id), color: '#71717a', order: 999 };
const fallbackName = (id: string) => (id === 'source' ? t('来源') : id === 'concept' ? t('理解') : id === 'output' ? t('输出') : t('卡片'));
/** the type new cards get when none is chosen: the first type that is not the paper-source type */
export const defaultKind = () => kinds().find((k) => k !== 'source') ?? 'card';

let started = false;
export function startCardTypes() {
  if (started) return;
  started = true;
  liveQuery(() => db.cardTypes.toArray()).subscribe((ts) => useCardTypes.setState({ types: [...ts].sort((a, b) => a.order - b.order) }));
  ensureTypes();
}

/** default types on first use, and a type for every kind a card uses (e.g. cards converted from questions) */
export async function ensureTypes() {
  const have = await db.cardTypes.toArray();
  const add: CardType[] = [];
  if (!have.length) add.push({ id: 'source', name: t('来源'), color: TYPE_COLORS[0], order: 0 }, { id: 'card', name: t('卡片'), color: TYPE_COLORS[1], order: 1 });
  const known = new Set([...have, ...add].map((x) => x.id));
  let order = Math.max(1, ...have.map((x) => x.order)) + 1;
  for (const k of new Set((await db.cards.toArray()).map((c) => c.kind))) {
    if (known.has(k)) continue;
    known.add(k);
    add.push({ id: k, name: fallbackName(k), color: k === 'output' ? TYPE_COLORS[2] : TYPE_COLORS[1], order: order++, ...(k === 'output' ? { list: true } : {}) });
  }
  if (add.length) await db.cardTypes.bulkPut(add);
}

export async function addType(name: string) {
  const ts = useCardTypes.getState().types;
  const id = nanoid(8);
  await db.cardTypes.put({ id, name: name.trim(), color: TYPE_COLORS[ts.length % TYPE_COLORS.length], order: Math.max(0, ...ts.map((x) => x.order)) + 1 });
  return id;
}

export const updateType = (id: string, changes: Partial<CardType>) => db.cardTypes.update(id, changes);

/** move a type one column left / right */
export async function moveType(id: string, dir: -1 | 1) {
  const ts = useCardTypes.getState().types;
  const i = ts.findIndex((x) => x.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= ts.length) return;
  await db.transaction('rw', db.cardTypes, async () => {
    await db.cardTypes.update(ts[i].id, { order: ts[j].order });
    await db.cardTypes.update(ts[j].id, { order: ts[i].order });
  });
}

/** delete a type; its cards move to another type */
export async function deleteType(id: string, moveTo: string) {
  await db.transaction('rw', db.cardTypes, db.cards, async () => {
    await db.cards.where('kind').equals(id).modify({ kind: moveTo });
    await db.cardTypes.delete(id);
  });
}
