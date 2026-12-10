/**
 * The four kinds of element on a card network:
 * topic (a theme that gathers cards), card (knowledge card with points), note (free annotation), source (citation of a paper).
 */
import { create } from 'zustand';
import { db, type CardType } from '../db';
import { t } from '../i18n';

export const CARD_COLORS = ['#5f8a6f', '#4f6d8a', '#b28a4c', '#6b5a86', '#b5483f', '#4a8486', '#7a756c'];

const defs = (): CardType[] => [
  { id: 'topic', name: t('主题卡片'), color: '#6b5a86', order: 0, list: true },
  { id: 'card', name: t('知识卡片'), color: '#4f6d8a', order: 1 },
  { id: 'note', name: t('注释卡片'), color: '#b28a4c', order: 2 },
  { id: 'source', name: t('引文卡片'), color: '#5f8a6f', order: 3 },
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
