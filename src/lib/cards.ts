/** Knowledge cards: the card dataset, connections between cards, and their place on the boards (card networks). */
import { nanoid } from 'nanoid';
import { db, type BoardCard, type Card, type CardKind, type CardLink, type Paper, type Side } from '../db';
import { authorShort } from './citation';
import { cardId as boardId } from './board';
import { richMarkdown } from './rich';
import { t } from '../i18n';
import { typeOf } from './cardTypes';

export { kinds, defaultKind } from './cardTypes';
export const kindLabel = (k: CardKind) => typeOf(k).name;
/** colours a topic card can take instead of the default purple */
export const TOPIC_COLORS: Record<string, [string, string]> = { blue: ['#2c5d8a', '蓝'], teal: ['#2f8794', '青'], green: ['#2e7566', '绿'], yellow: ['#c9971c', '黄'], orange: ['#b8622b', '橙'], red: ['#a9473f', '红'], gray: ['#7a756c', '灰'] };
export const cardColor = (c?: Pick<Card, 'kind' | 'color'>) => (c?.kind === 'topic' && c.color && TOPIC_COLORS[c.color]?.[0]) || typeOf(c?.kind ?? '').color;
export const isList = (k: CardKind) => !!typeOf(k).list;

export const GRID = 20;
export const snap = (v: number) => Math.round(v / GRID) * GRID;
export const cardW = (k: CardKind) => (k === 'source' ? 200 : 220);

export const paperLabel = (p: Paper) => `${authorShort(p)} ${p.year ?? ''}`.trim();
export const sourceIdFor = (paperId: string) => 'p-' + paperId;
const ref = (cardId: string) => 'c:' + cardId;

export async function createCard(kind: CardKind, title = '', extra: Partial<Card> = {}) {
  const id = extra.id ?? nanoid();
  const now = Date.now();
  await db.cards.put({ id, kind, title, rows: [], note: '', createdAt: now, updatedAt: now, ...extra });
  return id;
}

export async function updateCard(id: string, changes: Partial<Card>) {
  await db.cards.update(id, { ...changes, updatedAt: Date.now() });
}

/** delete a card everywhere: its connections and its places on all boards */
export async function deleteCard(id: string) {
  const img = (await db.cards.get(id))?.image?.id;
  if (img) await db.cardImages.delete(img);
  await db.transaction('rw', db.cards, db.cardLinks, db.boardCards, async () => {
    await db.cardLinks.where('from').equals(id).delete();
    await db.cardLinks.where('to').equals(id).delete();
    await db.boardCards.filter((b) => b.ref === ref(id)).delete();
    await db.cards.delete(id);
  });
}

export async function addRow(cardId: string, text = '', page?: number, afterRow?: string) {
  const c = await db.cards.get(cardId);
  if (!c) return '';
  const row = { id: nanoid(8), text, ...(page ? { page } : {}) };
  const rows = [...c.rows];
  const i = afterRow ? rows.findIndex((r) => r.id === afterRow) : -1;
  rows.splice(i >= 0 ? i + 1 : rows.length, 0, row);
  await updateCard(cardId, { rows });
  return row.id;
}

export async function updateRow(cardId: string, rowId: string, text: string) {
  const c = await db.cards.get(cardId);
  if (c) await updateCard(cardId, { rows: c.rows.map((r) => (r.id === rowId ? { ...r, text } : r)) });
}

/** remove a row; connections into or out of it are kept on the card itself */
export async function deleteRow(cardId: string, rowId: string) {
  const c = await db.cards.get(cardId);
  if (!c) return;
  await db.transaction('rw', db.cards, db.cardLinks, async () => {
    await updateCard(cardId, { rows: c.rows.filter((r) => r.id !== rowId) });
    await db.cardLinks.where('to').equals(cardId).filter((l) => l.toRow === rowId).modify((l) => void delete l.toRow);
    await db.cardLinks.where('from').equals(cardId).filter((l) => l.fromRow === rowId).modify((l) => void delete l.fromRow);
  });
}

export async function moveRow(cardId: string, rowId: string, dir: -1 | 1) {
  const c = await db.cards.get(cardId);
  if (!c) return;
  const i = c.rows.findIndex((r) => r.id === rowId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= c.rows.length) return;
  const rows = [...c.rows];
  [rows[i], rows[j]] = [rows[j], rows[i]];
  await updateCard(cardId, { rows });
}

export async function linkCards(from: string, to: string, opts: { fromRow?: string; toRow?: string; fromSide?: Side; toSide?: Side; label?: string; tone?: 'refutes'; id?: string } = {}) {
  if (from === to) return null;
  const dup = await db.cardLinks.where('from').equals(from).filter((l) => !l.inside && l.to === to && (l.fromRow ?? '') === (opts.fromRow ?? '') && (l.toRow ?? '') === (opts.toRow ?? '')).first();
  if (dup) return dup.id;
  const id = opts.id ?? nanoid();
  const link: CardLink = { id, from, to, label: opts.label ?? '', createdAt: Date.now() };
  if (opts.fromRow) link.fromRow = opts.fromRow;
  if (opts.toRow) link.toRow = opts.toRow;
  if (opts.tone) link.tone = opts.tone;
  if (opts.fromSide && !opts.fromRow) link.fromSide = opts.fromSide;
  if (opts.toSide && !opts.toRow) link.toSide = opts.toSide;
  await db.cardLinks.put(link);
  return id;
}

/** a typed web address made usable: adds https:// when no scheme is given; only http(s) addresses are kept */
export function cleanUrl(v: string) {
  const s = v.trim();
  if (!s) return '';
  if (/^doi:\s*/i.test(s)) return 'https://doi.org/' + s.replace(/^doi:\s*/i, '');
  if (/^10\.\d{4,}\//.test(s)) return 'https://doi.org/' + s;
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return '';
  return 'https://' + s;
}
/** an address safe to open (http/https only) */
export const safeUrl = (u?: string) => (u && /^https?:\/\//i.test(u) ? u : undefined);

export const updateLink = (id: string, changes: Partial<CardLink>) => db.cardLinks.update(id, changes);
export const deleteLink = (id: string) => db.cardLinks.delete(id);

/** the source card standing for a library paper (one per paper; created when first needed) */
export async function sourceCardFor(paper: Paper) {
  const id = sourceIdFor(paper.id);
  if (!(await db.cards.get(id))) await createCard('source', paperLabel(paper), { id, paperId: paper.id });
  return id;
}

// ---------- boards ----------
export async function placeCard(netId: string, cardId: string, x: number, y: number) {
  const id = boardId(netId, ref(cardId));
  const old = await db.boardCards.get(id);
  await db.boardCards.put({ ...(old ?? { id, netId, ref: ref(cardId), createdAt: Date.now() }), x: snap(x), y: snap(y) } as BoardCard);
}

/** a frame around some cards on a board, with a note on top */
export async function addFrame(netId: string, x: number, y: number, w: number, h: number, text = '') {
  const ref = 'f:' + nanoid(8);
  await db.boardCards.put({ id: boardId(netId, ref), netId, ref, x: snap(x), y: snap(y), w: snap(w), h: snap(h), text, createdAt: Date.now() });
  return boardId(netId, ref);
}

export async function removeFromBoard(netId: string, cardId: string) {
  await db.boardCards.delete(boardId(netId, ref(cardId)));
}

/** boards a card is on */
export async function boardsOf(cardId: string) {
  return (await db.boardCards.filter((b) => b.ref === ref(cardId)).toArray()).map((b) => b.netId);
}

/** a free spot on a board for a new card of this kind, near (x, y) if given, else at the bottom of its lane */
export async function freeSpot(netId: string, kind: CardKind, near?: { x: number; y: number }) {
  const placed = await db.boardCards.where('netId').equals(netId).toArray();
  const cards = new Map((await db.cards.bulkGet(placed.map((b) => b.ref.slice(2)))).filter(Boolean).map((c) => [c!.id, c!]));
  const onBoard = placed.filter((b) => cards.has(b.ref.slice(2)));
  const rects = onBoard.map((b) => {
    const c = cards.get(b.ref.slice(2))!;
    return { x: b.x, y: b.y, w: b.w ?? cardW(c.kind), h: 60 + Math.max(c.rows.length, c.kind === 'source' || isList(c.kind) ? 4 : 1) * 24 };
  });
  let x: number, y: number;
  if (near) ({ x, y } = near);
  else {
    // under the cards of the same kind, else under everything
    const same = onBoard.filter((b) => cards.get(b.ref.slice(2))!.kind === kind);
    const pool = same.length ? same : onBoard;
    x = pool.length ? Math.min(...pool.map((b) => b.x)) : 0;
    y = pool.length ? Math.max(...pool.map((b) => b.y)) : 0;
  }
  const w = cardW(kind),
    h = 120;
  const free = (x: number, y: number) => rects.every((r) => x + w + 20 <= r.x || x >= r.x + r.w + 20 || y + h + 20 <= r.y || y >= r.y + r.h + 20);
  for (let i = 0; i < 200 && !free(x, y); i++) y += GRID;
  return { x: snap(x), y: snap(y) };
}

/** whether a card shows its entries (topics, text and picture cards do not) */
export const showsRows = (c?: Card) => !!c && c.kind !== 'topic' && !c.asText && !c.asImage;

/** show a source next to a card on every board that has the card; returns the new places */
async function placeBeside(src: string, targetId: string) {
  const target = ref(targetId);
  const made: string[] = [];
  for (const b of await db.boardCards.filter((b) => b.ref === target).toArray()) {
    const id = boardId(b.netId, ref(src));
    if (await db.boardCards.get(id)) continue;
    const spot = await freeSpot(b.netId, 'source', { x: b.x - 300, y: b.y });
    await placeCard(b.netId, src, spot.x, spot.y);
    if (b.regions) await db.boardCards.update(id, { regions: b.regions }); // on a map: in the same regions
    made.push(id);
  }
  return made;
}

/**
 * attach a paper to an understanding card: the excerpt becomes a row of that card, or the wording cited by the entry `row`.
 * inside: kept in the card as a small tag; else the paper's source card stands next to it, joined by a line
 */
export async function attachPaper(paper: Paper, targetId: string, excerpt = '', page?: number, tone?: 'refutes', opts: { row?: string; inside?: boolean } = {}) {
  const src = await sourceCardFor(paper);
  const text = excerpt.trim();
  const asQuote = !!opts.row || (opts.inside && !showsRows(await db.cards.get(targetId)));
  const toRow = opts.row ?? (text && !asQuote ? await addRow(targetId, text, page) : undefined);
  if (opts.inside) {
    await addCite(src, targetId, { toRow, page, quote: asQuote ? text : undefined, tone });
    return src;
  }
  const id = await linkCards(src, targetId, { toRow, tone });
  if (id && opts.row && text) await updateLink(id, { quote: text, page });
  await placeBeside(src, targetId);
  return src;
}

// ---------- citations kept inside a card ----------
export async function addCite(src: string, to: string, opts: { toRow?: string; page?: number; quote?: string; tone?: 'refutes' } = {}) {
  if (src === to) return null;
  const same = (l: CardLink) => !!l.inside && l.to === to && (l.toRow ?? '') === (opts.toRow ?? '') && (l.page ?? 0) === (opts.page ?? 0) && (l.quote ?? '') === (opts.quote ?? '');
  const dup = await db.cardLinks.where('from').equals(src).filter(same).first();
  if (dup) return dup.id;
  const link: CardLink = { id: nanoid(), from: src, to, label: '', inside: true, createdAt: Date.now() };
  if (opts.toRow) link.toRow = opts.toRow;
  if (opts.page) link.page = opts.page;
  if (opts.quote) link.quote = opts.quote;
  if (opts.tone) link.tone = opts.tone;
  await db.cardLinks.put(link);
  return link.id;
}

/**
 * a source card taken into a card (or one of its entries): the lines between the two become tags, a new tag is made when none was there.
 * On this board the source card goes away unless lines still join it to other cards. Returns how to take it all back.
 */
export async function takeIn(netId: string, src: string, to: string, row?: string) {
  return db.transaction('rw', db.cards, db.cardLinks, db.boardCards, async () => {
    const [s, target] = await Promise.all([db.cards.get(src), db.cards.get(to)]);
    const all = await db.cardLinks.filter((l) => l.from === src || l.to === src).toArray();
    const mine = all.filter((l) => !l.inside && l.from === src && l.to === to);
    for (const l of mine) {
      const said = s?.rows.find((r) => r.id === l.fromRow); // a line from one of the source's own excerpts
      const toRow = l.toRow ?? row;
      const page = l.page ?? said?.page ?? target?.rows.find((r) => r.id === l.toRow)?.page;
      await db.cardLinks.update(l.id, { inside: true, toRow, page, quote: l.quote ?? (said?.text || undefined) });
    }
    const there = (l: CardLink) => l.from === src && l.to === to && ((l.toRow ?? '') === (row ?? '') || (mine.includes(l) && !l.toRow));
    const made = all.some(there) ? null : await addCite(src, to, { toRow: row });
    const place = boardId(netId, ref(src));
    const old = await db.boardCards.get(place);
    const onBoard = new Set((await db.boardCards.where('netId').equals(netId).toArray()).map((b) => (b.ref.startsWith('c:') ? b.ref.slice(2) : b.id)));
    const busy = all.some((l) => !l.inside && !mine.includes(l) && onBoard.has(l.from === src ? l.to : l.from));
    if (old && !busy) await db.boardCards.delete(place);
    return () =>
      db.transaction('rw', db.cardLinks, db.boardCards, async () => {
        if (made) await db.cardLinks.delete(made);
        await db.cardLinks.bulkPut(mine);
        if (old) await db.boardCards.put(old);
      });
  });
}

/** a tag turned into a source card of its own with a line; returns how to take it back */
export async function takeOut(l: CardLink) {
  await db.cardLinks.update(l.id, { inside: undefined });
  const made = await placeBeside(l.from, l.to);
  return async () => {
    await db.cardLinks.update(l.id, { inside: true });
    await db.boardCards.bulkDelete(made);
  };
}

/** Markdown outline of a board: outputs → understanding cards → their points, with [@citeKey] of the sources feeding them */
export async function boardMarkdown(netId: string) {
  const placed = await db.boardCards.where('netId').equals(netId).toArray();
  const ids = placed.filter((b) => b.ref.startsWith('c:')).sort((a, b) => a.y - b.y).map((b) => b.ref.slice(2));
  const cards = (await db.cards.bulkGet(ids)).filter(Boolean) as Card[];
  const links = await db.cardLinks.toArray();
  const papers = new Map((await db.papers.toArray()).map((p) => [p.id, p]));
  const byId = new Map(cards.map((c) => [c.id, c]));
  // citations inside cards name sources that need not stand on the board
  const inside = links.filter((l) => l.inside && byId.has(l.to));
  const cited = new Map((await db.cards.bulkGet([...new Set(inside.map((l) => l.from))])).filter(Boolean).map((c) => [c!.id, c!]));
  const cite = (l: CardLink) => {
    const s = l.inside ? cited.get(l.from) : byId.get(l.from);
    const p = s?.paperId ? papers.get(s.paperId) : undefined;
    const pg = l.inside && l.page ? `, p. ${l.page}` : '';
    return p ? `[@${p.citeKey}${pg}]` : s ? `(${s.title}${pg})` : '';
  };
  const out: string[] = [];
  const concept = (c: Card, level: number) => {
    out.push(`${'#'.repeat(level)} ${c.title || t('（无标题）')}`, '');
    if (c.note) out.push(richMarkdown(c.note), '');
    const srcIn = links.filter((l) => l.to === c.id && (!l.toRow || c.asText) && (l.inside || byId.get(l.from)?.kind === 'source')).map(cite).filter(Boolean);
    if (srcIn.length) out.push(t('来源：') + srcIn.join(' '), '');
    for (const r of c.asText ? [] : c.rows) {
      const cs = links.filter((l) => l.to === c.id && l.toRow === r.id).map(cite).filter(Boolean);
      out.push(`- ${r.text}${cs.length ? ' ' + cs.join(' ') : ''}`);
    }
    if (c.rows.length) out.push('');
  };
  const outputs = cards.filter((c) => isList(c.kind));
  const used = new Set<string>();
  for (const o of outputs) {
    out.push(`# ${o.title || t('（无标题）')}`, '');
    const own = inside.filter((l) => l.to === o.id).map(cite).filter(Boolean);
    if (own.length) out.push(t('来源：') + own.join(' '), '');
    for (const l of links.filter((l) => l.to === o.id && !l.inside)) {
      const c = byId.get(l.from);
      if (c && c.kind !== 'source' && !isList(c.kind)) (concept(c, 2), used.add(c.id));
    }
  }
  const rest = cards.filter((c) => c.kind !== 'source' && !isList(c.kind) && !used.has(c.id));
  if (rest.length && outputs.length) out.push(`# ${t('其他理解')}`, '');
  for (const c of rest) concept(c, outputs.length ? 2 : 2);
  return out.join('\n');
}

// ---------- one-time conversion of the former research-question network ----------
/**
 * Questions become understanding cards, attached papers become source cards (their findings become rows),
 * sub-questions and drawn lines become connections, note cards become understanding cards.
 * Ids are derived from the old ids, so two devices converting the same data produce the same cards.
 */
export async function migrateQuestions() {
  const [questions, qLinks, oldBoard, oldEdges] = await Promise.all([db.questions.toArray(), db.questionLinks.toArray(), db.boardCards.toArray(), db.boardEdges.toArray()]);
  const legacyBoard = oldBoard.filter((b) => !b.ref.startsWith('c:') && !b.ref.startsWith('f:'));
  if (!questions.length && !qLinks.length && !legacyBoard.length && !oldEdges.length) return false;
  const papers = new Map((await db.papers.toArray()).map((p) => [p.id, p]));
  const now = Date.now();
  const roleText: Record<string, string> = { raises: t('提出问题'), method: t('方法'), background: t('背景') };
  await db.transaction('rw', [db.questions, db.questionLinks, db.boardCards, db.boardEdges, db.cards, db.cardLinks], async () => {
    const cards = new Map<string, Card>();
    const links: CardLink[] = [];
    const netOfQ = new Map(questions.map((q) => [q.id, q.networkId || 'default']));
    for (const q of questions) cards.set('q-' + q.id, { id: 'q-' + q.id, kind: 'concept', title: q.text, rows: [], note: q.note ?? '', createdAt: q.createdAt ?? now, updatedAt: now });
    for (const l of qLinks) {
      const p = papers.get(l.paperId);
      const qc = cards.get('q-' + l.questionId);
      if (!p || !qc) continue;
      const sid = sourceIdFor(p.id);
      if (!cards.has(sid)) cards.set(sid, (await db.cards.get(sid)) ?? { id: sid, kind: 'source', title: paperLabel(p), rows: [], note: '', paperId: p.id, createdAt: now, updatedAt: now });
      let toRow: string | undefined;
      if (l.finding?.trim()) {
        toRow = 'r-' + l.id;
        qc.rows.push({ id: toRow, text: l.finding.trim(), ...(l.page ? { page: l.page } : {}) });
      }
      links.push({ id: 'l-' + l.id, from: sid, to: qc.id, ...(toRow ? { toRow } : {}), label: roleText[l.role] ?? '', ...(l.role === 'refutes' ? { tone: 'refutes' as const } : {}), createdAt: l.createdAt ?? now });
    }
    for (const q of questions) if (q.parentId && cards.has('q-' + q.parentId)) links.push({ id: 'sub-' + q.id, from: 'q-' + q.parentId, to: 'q-' + q.id, label: '', createdAt: now });
    // board places
    const place: BoardCard[] = [];
    const mapRef = (r: string) => (r.startsWith('q:') ? 'q-' + r.slice(2) : r.startsWith('p:') ? sourceIdFor(r.slice(2)) : r.startsWith('n:') ? 'n-' + r.slice(2) : '');
    for (const b of legacyBoard) {
      const cid = mapRef(b.ref);
      if (b.ref.startsWith('n:')) {
        const [title, ...rest] = (b.text ?? '').split('\n');
        cards.set(cid, { id: cid, kind: 'concept', title: title.trim(), rows: rest.filter((x) => x.trim()).map((x, i) => ({ id: 'r' + i, text: x.trim() })), note: '', createdAt: b.createdAt ?? now, updatedAt: now });
      }
      if (!cards.has(cid) && !(cid.startsWith('p-') && papers.has(cid.slice(2)))) continue;
      if (cid.startsWith('p-') && !cards.has(cid)) {
        const p = papers.get(cid.slice(2))!;
        cards.set(cid, { id: cid, kind: 'source', title: paperLabel(p), rows: [], note: '', paperId: p.id, createdAt: now, updatedAt: now });
      }
      place.push({ id: boardId(b.netId, ref(cid)), netId: b.netId, ref: ref(cid), x: snap(b.x), y: snap(b.y), createdAt: b.createdAt ?? now });
    }
    for (const e of oldEdges) {
      const a = mapRef(e.from),
        b = mapRef(e.to);
      if (cards.has(a) && cards.has(b)) links.push({ id: 'e-' + e.id, from: a, to: b, label: e.label ?? '', createdAt: e.createdAt ?? now });
    }
    // cards that had no place yet: lay them out on their network's board (sources left, understanding right)
    const placed = new Set(place.map((p) => p.id));
    const lane = new Map<string, { s: number; c: number }>();
    for (const q of [...questions].sort((a, b) => a.order - b.order)) {
      const net = netOfQ.get(q.id)!;
      let ln = lane.get(net);
      if (!ln) {
        const ys = place.filter((p) => p.netId === net).map((p) => p.y);
        const y0 = ys.length ? snap(Math.max(...ys) + 240) : 0;
        ln = { s: y0, c: y0 };
      }
      const id = boardId(net, ref('q-' + q.id));
      if (!placed.has(id)) (place.push({ id, netId: net, ref: ref('q-' + q.id), x: 420, y: ln.c, createdAt: now }), placed.add(id), (ln.c += 60 + 30 * Math.max(1, cards.get('q-' + q.id)!.rows.length) + 40));
      for (const l of links.filter((l) => l.to === 'q-' + q.id && l.from.startsWith('p-'))) {
        const sid = boardId(net, ref(l.from));
        if (!placed.has(sid)) (place.push({ id: sid, netId: net, ref: ref(l.from), x: 0, y: ln.s, createdAt: now }), placed.add(sid), (ln.s += 200));
      }
      lane.set(net, ln);
    }
    await db.cards.bulkPut([...cards.values()]);
    await db.cardLinks.bulkPut(links);
    await db.boardCards.bulkPut(place);
    await db.boardCards.bulkDelete(legacyBoard.map((b) => b.id));
    await db.boardEdges.clear();
    await db.questionLinks.clear();
    await db.questions.clear();
  });
  return true;
}
