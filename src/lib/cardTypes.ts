/**
 * The four kinds of element on a card network:
 * topic (a theme that gathers cards), card (knowledge card with points), note (free annotation), source (citation of a paper).
 */
import { create } from 'zustand';
import { db, type CardType } from '../db';
import { t } from '../i18n';

export const CARD_COLORS = ['#2e7566', '#2c5d8a', '#b0813a', '#574a8f', '#a9473f', '#3d7c86', '#7a756c'];

const defs = (): CardType[] => [
  { id: 'topic', name: t('主题'), color: '#574a8f', order: 0, list: true },
  { id: 'card', name: t('知识'), color: '#2c5d8a', order: 1 },
  { id: 'note', name: t('注释'), color: '#b0813a', order: 2 },
  { id: 'source', name: t('引文'), color: '#2e7566', order: 3 },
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
