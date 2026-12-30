/** Map networks: base maps, the regions cards belong to, region colours and lines between regions. */
import { richMarkdown } from './rich';
import { nanoid } from 'nanoid';
import { useEffect, useState } from 'react';
import { db, type Card, type MapFlow } from '../db';
import { t, useLang } from '../i18n';
import { cardId as boardId } from './board';
import { freeSpot, removeFromBoard } from './cards';
import type { MapKind } from './mapList';

export interface Region {
  id: string;
  zh: string;
  ja: string;
  en: string;
  x: number; // where its name goes
  y: number;
  w: number; // width of its largest piece
  s: number; // smaller side of its largest piece: tiny regions also get a dot
  d: string; // outline (SVG path)
}
export interface BaseMap {
  width: number;
  height: number;
  regions: Region[];
}

/** region colours, soft enough to read names on */
export const MAP_COLORS: Record<string, string> = { red: '#e6a79f', orange: '#efc597', yellow: '#ecdf9a', green: '#a9d0b4', blue: '#a5c4e0', purple: '#c3b4e0', gray: '#c4c0b8' };
export const MAP_COLOR_NAMES: Record<string, string> = { red: '红', orange: '橙', yellow: '黄', green: '绿', blue: '蓝', purple: '紫', gray: '灰' };

// the outlines are separate files, loaded only when a map is opened
const loaders = import.meta.glob<BaseMap>('../maps/*.json', { import: 'default' });
export async function loadMap(kind: MapKind) {
  const load = loaders[`../maps/${kind}.json`];
  if (!load) throw new Error('Unknown base map: ' + kind); // made with a newer version of the app
  return load();
}

export function useBaseMap(kind: MapKind | undefined) {
  const [got, setGot] = useState<{ kind: MapKind; map: BaseMap } | null>(null);
  useEffect(() => {
    let live = true;
    if (kind) loadMap(kind).then((map) => live && setGot({ kind, map }), (e) => console.error('Failed to load the base map', e));
    return () => void (live = false);
  }, [kind]);
  return got && got.kind === kind ? got.map : null;
}

export const regionName = (r: Region) => r[useLang.getState().lang];

/** put a card into a region (it keeps the regions it already has) */
export async function placeInRegion(netId: string, cardId: string, region: string) {
  const card = await db.cards.get(cardId);
  if (!card) return;
  const id = boardId(netId, 'c:' + cardId);
  // a whiteboard place is kept too, so the record is complete like any other
  const spot = await freeSpot(netId, card.kind);
  await db.transaction('rw', db.boardCards, async () => {
    const old = await db.boardCards.get(id);
    const regions = [...new Set([...(old?.regions ?? []), region])];
    await db.boardCards.put({ ...(old ?? { id, netId, ref: 'c:' + cardId, ...spot, createdAt: Date.now() }), regions });
  });
}

/** take a card out of a region; out of its last one, it leaves the map (and stays in the card dataset) */
export async function takeFromRegion(netId: string, cardId: string, region: string) {
  const id = boardId(netId, 'c:' + cardId);
  const rest = ((await db.boardCards.get(id))?.regions ?? []).filter((r) => r !== region);
  if (rest.length) await db.boardCards.update(id, { regions: rest });
  else await removeFromBoard(netId, cardId);
}

// colours, legend and lines are kept in the network's own record; single entries are changed by path
export const setRegionColor = (netId: string, region: string, color?: string) => db.questionNets.update(netId, { [`regionColors.${region}`]: color } as object);
export const setColorName = (netId: string, color: string, name: string) => db.questionNets.update(netId, { [`colorNames.${color}`]: name.trim() || undefined } as object);
export async function addFlow(netId: string, from: string, to: string) {
  if (from === to) return;
  await db.questionNets.update(netId, { [`flows.${nanoid(8)}`]: { from, to, label: '', at: Date.now() } satisfies MapFlow } as object);
}
export const updateFlow = (netId: string, id: string, changes: Partial<MapFlow>) =>
  db.questionNets.update(netId, Object.fromEntries(Object.entries(changes).map(([k, v]) => [`flows.${id}.${k}`, v])) as object);
export const deleteFlow = (netId: string, id: string) => db.questionNets.update(netId, { [`flows.${id}`]: undefined } as object);

export const flowSign = (f: MapFlow) => (f.dir === 'both' ? '↔' : f.dir === 'none' ? '—' : '→');

/** Markdown outline of a map: region → its cards → their points, with [@citeKey] of the papers, then the lines */
export async function mapMarkdown(netId: string) {
  const net = await db.questionNets.get(netId);
  if (!net?.map) return '';
  const names = new Map((await loadMap(net.map)).regions.map((r) => [r.id, regionName(r)]));
  const [placed, links, papers, all] = await Promise.all([db.boardCards.where('netId').equals(netId).toArray(), db.cardLinks.toArray(), db.papers.toArray(), db.cards.toArray()]);
  const cards = new Map(all.map((c) => [c.id, c]));
  const key = new Map(papers.map((p) => [p.id, p.citeKey]));
  const cite = (c?: Card) => (c?.paperId && key.has(c.paperId) ? `[@${key.get(c.paperId)}]` : '');
  const cites = (id: string, row?: string) => [...new Set(links.filter((l) => l.to === id && l.toRow === row).map((l) => cite(cards.get(l.from))))].filter(Boolean).join(' ');
  const out: string[] = [];
  const section = (title: string, color: string | undefined, here: Card[]) => {
    const meaning = color && net.colorNames?.[color];
    out.push(`# ${title}${meaning ? `（${meaning}）` : ''}`, '');
    for (const c of here) {
      out.push(`## ${c.title || t('（无标题）')} ${[cite(c), cites(c.id)].filter(Boolean).join(' ')}`.trimEnd(), '');
      if (c.note) out.push(richMarkdown(c.note), '');
      if (!c.asText) for (const r of c.rows) out.push(`- ${r.text} ${cites(c.id, r.id)}`.trimEnd());
      if (!c.asText && c.rows.length) out.push('');
    }
  };
  const of = (test: (regions: string[]) => boolean) =>
    placed.filter((b) => b.ref.startsWith('c:') && test(b.regions ?? [])).map((b) => cards.get(b.ref.slice(2))).filter((c): c is Card => !!c);
  for (const [id, name] of names) {
    const here = of((rs) => rs.includes(id));
    if (here.length || net.regionColors?.[id]) section(name, net.regionColors?.[id], here);
  }
  const loose = of((rs) => !rs.length);
  if (loose.length) section(t('未放到区域'), undefined, loose);
  const flows = Object.values(net.flows ?? {}).sort((a, b) => a.at - b.at);
  if (flows.length) out.push(`# ${t('区域连线')}`, '', ...flows.map((f) => `- ${names.get(f.from)} ${flowSign(f)} ${names.get(f.to)}${f.label ? `: ${f.label}` : ''}`), '');
  return out.join('\n');
}
