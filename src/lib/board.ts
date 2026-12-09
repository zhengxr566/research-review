/** Whiteboard of a question network: card positions, free note cards and hand-drawn connections. */
import { nanoid } from 'nanoid';
import { db, type BoardCard, type BoardEdge } from '../db';

export const cardId = (netId: string, ref: string) => `${netId}|${ref}`;

/** card colours (Heptabase-like soft tints): name → [background, border] */
export const CARD_COLORS: Record<string, [string, string]> = {
  red: ['#fdecec', '#f3b4b4'],
  orange: ['#fdf0e2', '#f1c48e'],
  yellow: ['#fdf8dc', '#e9d77a'],
  green: ['#e8f5ee', '#9fd3b5'],
  blue: ['#e8f0fd', '#a9c3f2'],
  purple: ['#f1ebfd', '#c7b2f1'],
  gray: ['#f1f1f3', '#cfcfd6'],
};

export async function savePositions(netId: string, pos: { ref: string; x: number; y: number }[]) {
  if (!pos.length) return;
  await db.transaction('rw', db.boardCards, async () => {
    const old = await db.boardCards.bulkGet(pos.map((p) => cardId(netId, p.ref)));
    await db.boardCards.bulkPut(
      pos.map((p, i) => ({ ...(old[i] ?? { id: cardId(netId, p.ref), netId, ref: p.ref, createdAt: Date.now() }), x: Math.round(p.x), y: Math.round(p.y) })),
    );
  });
}

export async function updateCard(netId: string, ref: string, changes: Partial<BoardCard>) {
  const id = cardId(netId, ref);
  const old = await db.boardCards.get(id);
  await db.boardCards.put({ ...(old ?? { id, netId, ref, x: 0, y: 0, createdAt: Date.now() }), ...changes });
}

/** a new note card; returns its ref */
export async function addNote(netId: string, x: number, y: number, text = '') {
  const ref = 'n:' + nanoid();
  await db.boardCards.add({ id: cardId(netId, ref), netId, ref, x: Math.round(x), y: Math.round(y), text, createdAt: Date.now() });
  return ref;
}

/** put a paper on the board without linking it to a question */
export async function pinPaper(netId: string, paperId: string, x: number, y: number) {
  await updateCard(netId, 'p:' + paperId, { pinned: true, x: Math.round(x), y: Math.round(y) });
}

/** remove a note card / unpin a paper card, with the connections drawn to it */
export async function removeCard(netId: string, ref: string) {
  await db.transaction('rw', db.boardCards, db.boardEdges, async () => {
    if (ref.startsWith('n:')) await db.boardCards.delete(cardId(netId, ref));
    else await db.boardCards.update(cardId(netId, ref), { pinned: false });
    await db.boardEdges.where('netId').equals(netId).filter((e) => e.from === ref || e.to === ref).delete();
  });
}

export async function addEdge(netId: string, from: string, to: string, label = '') {
  const dup = await db.boardEdges.where('netId').equals(netId).filter((e) => (e.from === from && e.to === to) || (e.from === to && e.to === from)).first();
  if (dup) return dup.id;
  const id = nanoid();
  await db.boardEdges.add({ id, netId, from, to, label, createdAt: Date.now() });
  return id;
}

export async function updateEdge(id: string, changes: Partial<BoardEdge>) {
  await db.boardEdges.update(id, changes);
}

export async function deleteEdge(id: string) {
  await db.boardEdges.delete(id);
}
