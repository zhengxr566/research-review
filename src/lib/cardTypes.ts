/**
 * The four kinds of element on a card network:
 * topic (a theme that gathers cards), card (knowledge card with points), note (free annotation), source (citation of a paper).
 */
import { create } from 'zustand';
import { db, type CardType } from '../db';
import { t } from '../i18n';

export const CARD_COLORS = ['#1f8a5b', '#4a74c9', '#c08a2e', '#8a5cc9', '#c94a4a', '#2f9aa0', '#71717a'];

const defs = (): CardType[] => [
  { id: 'topic', name: t('主题卡片'), color: '#8a5cc9', order: 0, list: true },
  { id: 'card', name: t('知识卡片'), color: '#4a74c9', order: 1 },
  { id: 'note', name: t('注释卡片'), color: '#c08a2e', order: 2 },
  { id: 'source', name: t('引文卡片'), color: '#3f9d5d', order: 3 },
];

export const useCardTypes = create<{ types: CardType[] }>(() => ({ types: defs() }));
export const kinds = () => useCardTypes.getState().types.map((x) => x.id);
export const typeOf = (id: string): CardType => useCardTypes.getState().types.find((x) => x.id === id) ?? useCardTypes.getState().types[1];
export const defaultKind = () => 'card';

export function startCardTypes() {
  useCardTypes.setState({ types: defs() }); // names follow the current language
}

/** cards of kinds from earlier versions become one of the four kinds */
export async function ensureTypes() {
  const known = new Set(['topic', 'card', 'note', 'source']);
  await db.cards
    .filter((c) => !known.has(c.kind))
    .modify((c) => {
      c.kind = c.kind === 'output' ? 'topic' : 'card';
    });
}
