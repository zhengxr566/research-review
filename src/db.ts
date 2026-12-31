import Dexie, { type Table } from 'dexie';
import type { MapKind } from './lib/mapList';

export interface Paper {
  id: string;
  title: string;
  authors: string[]; // "Last, First"
  year?: number;
  journal?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  doi?: string;
  url?: string; // first web address (also used in citations)
  urls?: string[]; // further web addresses
  outline?: OutlineEntry[]; // the reader's table of contents as edited by the user (replaces the PDF's own)
  abstract?: string;
  keywords: string[];
  tags: string[];
  collectionIds: string[];
  citeKey: string;
  keyOwn?: boolean; // the user wrote the citation key: it no longer follows author and year
  favorite: boolean;
  read: boolean;
  addedAt: number;
  lastOpenedAt?: number;
  hasFile: boolean;
  fileName?: string;
  fullText?: string;
  ocrText?: string; // text recognised (OCR) from scanned pages, searched with the full text
  notes?: string; // general paper notes
  type?: string; // article, book, ...
}

export interface PaperFile {
  paperId: string;
  data: Blob;
}

/** One line of a paper's table of contents: its title, the page it opens, its depth (0 = top) */
export interface OutlineEntry {
  title: string;
  page: number;
  level: number;
}

/** Paper collections (folders in "My Library") */
export interface Collection {
  id: string;
  name: string;
  parentId: string | null;
  order: number;
}

/** A normalized rect in page coordinates (0..1) */
export interface NRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Annotation {
  id: string;
  paperId: string;
  page: number; // 1-based
  kind: 'highlight' | 'note';
  rects: NRect[];
  text: string;
  color: string;
  note: string;
  createdAt: number;
  topicItemIds: string[];
}

/** Folders that hold topic libraries */
export interface TopicFolder {
  id: string;
  name: string;
  parentId: string | null;
  order: number;
}

export interface Category {
  id: string;
  name: string;
  color: string;
}

export interface Topic {
  id: string;
  name: string;
  description: string;
  folderId: string | null;
  categories: Category[];
  createdAt: number;
  order: number;
}

/** An item collected into a topic library: an excerpt or a whole paper */
export interface TopicItem {
  id: string;
  topicId: string;
  type: 'excerpt' | 'paper';
  paperId: string;
  annotationId?: string;
  page?: number;
  text: string; // excerpt text (empty for paper items)
  categoryId: string | null;
  labels: string[];
  comment: string;
  order: number;
  createdAt: number;
}

/** Writing documents / memos attached to a topic */
export interface TopicDoc {
  id: string;
  topicId: string;
  title: string;
  kind: 'memo' | 'draft';
  content: string; // markdown with [@citeKey] citations
  updatedAt: number;
  order: number;
}

/** A research question: a node of the question network; can have sub-questions */
export interface ResearchQuestion {
  id: string;
  text: string;
  parentId: string | null;
  note: string;
  createdAt: number;
  order: number;
  networkId?: string; // which question network it belongs to (missing = 'default')
  x?: number; // remembered position in the network view
  y?: number;
}

/** id of a card type ('source' = library papers; the others are defined by the user) */
export type CardKind = string;

/** a user-defined card type: one column of a card network */
/** Text recognised (OCR) on one page of a scanned PDF: lines of words, positions as fractions of the page */
export interface OcrPage {
  id: string; // <paperId>_p<page>
  paperId: string;
  page: number;
  lines: { y: number; h: number; words: [x: number, w: number, text: string][] }[];
  text: string;
  at: number;
}

export interface CardType {
  id: string;
  name: string;
  color: string;
  order: number;
  list?: boolean; // its cards list the cards connected into them as bullets (e.g. an article outline)
}

/** one slot of a card: a point, an excerpt, a finding */
export interface CardRow {
  id: string;
  text: string;
  page?: number; // page of the source PDF it comes from
}

/** A knowledge card: a source (paper, book, lecture…), an understanding (concept) or an output (article, report…) */
export interface Card {
  id: string;
  kind: CardKind;
  title: string;
  rows: CardRow[];
  note: string;
  paperId?: string; // source cards: the library paper it stands for
  url?: string; // a web address kept with the card (http/https)
  color?: string; // topic cards: a chosen colour (a key of TOPIC_COLORS; default: the kind's purple)
  noTitle?: boolean; // the title is kept but not shown on the board
  titleOnly?: boolean; // topic cards: only the title, centred in the box (the list and note are hidden)
  asText?: boolean; // shown as a free-text note (its note) instead of entries; the entries are kept
  asImage?: boolean; // shown as its picture instead of entries (entries and note are kept)
  image?: { id: string; w: number; h: number }; // the picture (in cardImages) and its size in pixels
  createdAt: number;
  updatedAt: number;
}

/** A connection between two cards (optionally from / into one row of a card); shown on every board that has both */
export type Side = 't' | 'r' | 'b' | 'l';
export interface CardLink {
  id: string;
  from: string; // card ids
  fromRow?: string;
  to: string;
  toRow?: string;
  label: string;
  tone?: 'refutes';
  arrow?: 'back' | 'both' | 'none'; // default: an arrow at the target end
  dash?: 'solid' | 'dashed'; // default: decided by the kinds of the two cards
  color?: 'gray' | 'black'; // chosen line colour (default: decided by the kinds; red when refuting)
  bends?: Record<string, number>; // per board: where the line's middle segment was dragged to
  fromSide?: Side; // which side of the card the line leaves / enters (unset: chosen automatically)
  toSide?: Side;
  inside?: boolean; // a citation kept inside the target card: a small tag there instead of a source card and a line
  page?: number; // citations: the page of the source's PDF
  quote?: string; // citations: the original wording
  createdAt: number;
}

/** A card on a question network's whiteboard: where a question / paper sits, or a free note card */
export interface BoardCard {
  id: string; // `${netId}|${ref}`
  netId: string;
  ref: string; // 'q:<questionId>' | 'p:<paperId>' | 'n:<noteId>'
  x: number;
  y: number;
  text?: string; // note cards: the note (first line is the title)
  color?: string; // card colour name; frames: their colour (FRAME_COLORS key)
  collapsed?: boolean; // cards: their branch (the cards under them) is folded away on this board
  highlight?: boolean; // frames: drawn stronger, with a solid coloured border
  regions?: string[]; // map networks: the regions the card belongs to
  pinned?: boolean; // paper cards: kept on the board even when not linked to a question
  w?: number; // size set by hand (cards: width and least height; frames: their box)
  h?: number;
  createdAt: number;
}

/** A connection drawn by hand between two cards of a whiteboard */
export interface BoardEdge {
  id: string;
  netId: string;
  from: string; // card refs
  to: string;
  label: string;
  createdAt: number;
}

/** A separate research-question network (one theme / project) */
export interface QuestionNet {
  id: string;
  name: string;
  order: number;
  createdAt: number;
  folderId?: string | null; // the folder it is filed in (none = top level)
  map?: MapKind; // a map network: its cards belong to regions of this base map instead of positions on a whiteboard
  regionColors?: Record<string, string>; // map networks: region id → colour name (MAP_COLORS)
  colorNames?: Record<string, string>; // map networks: what each colour stands for (the legend)
  flows?: Record<string, MapFlow>; // map networks: lines drawn between regions
}

/** a line between two regions of a map network */
export interface MapFlow {
  from: string; // region ids
  to: string;
  label: string;
  dir?: 'both' | 'none'; // default: an arrow at the target
  at: number;
}

/** A picture shown on a card, as a data URL (scaled down to at most 1600 px) */
export interface CardImage {
  id: string;
  data: string;
  at: number;
}

/** Folders that hold card networks, nested like the topic-library folders */
export interface NetFolder {
  id: string;
  name: string;
  parentId: string | null;
  order: number;
}

/** A review table: papers as rows; columns filled from the library (auto) or written by the user */
export interface SheetCol {
  id: string;
  auto?: string; // which detail of the paper it shows
  name?: string; // the user's own columns
  w: number;
}
export interface Sheet {
  id: string;
  name: string;
  cols: SheetCol[];
  folderId?: string | null; // the research theme it is filed in (lib/themes.ts)
  freeze?: number; // so many columns from the left stay in view when scrolling sideways
  order: number;
  createdAt: number;
}
/** how a cell looks: its colour, the colour of its text, and where the text stands */
export interface CellStyle {
  bg?: string;
  fg?: string;
  al?: 'center' | 'right';
}
export interface SheetRow {
  id: string; // `${sheetId}|${paperId}`
  sheetId: string;
  paperId: string;
  order: number;
  cells: Record<string, string>; // column id → text
  style?: Record<string, CellStyle>; // column id → look
  h?: number; // height set by hand, in px
  gone?: { authors: string; year: string; title: string }; // the paper was deleted from the library
}

export type QuestionRole = 'raises' | 'supports' | 'refutes' | 'method' | 'background' | 'related';

/** A paper attached to a research question, with its role and a one-line finding */
export interface QuestionLink {
  id: string;
  questionId: string;
  paperId: string;
  role: QuestionRole;
  finding: string;
  page?: number;
  createdAt: number;
}

/** A paper suggested by the recommendation section (not yet in the library) */
export interface RecItem {
  oaId: string; // OpenAlex work id, e.g. W2919115771
  title: string;
  authors: string[]; // "Last, First"
  year?: number;
  date?: string; // publication date, YYYY-MM-DD
  journal?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  doi?: string;
  url?: string;
  oaUrl?: string; // open-access full text
  abstract?: string;
  citedBy: number;
  score: number;
  seedPaperIds: string[]; // library papers this suggestion is connected to
  citesSeeds: number; // how many library papers it cites
  terms?: string[]; // keywords of the scope it matches
}

/** Saved recommendations for one scope ('all' or a collection id); refreshed only on demand */
export interface Recommendation {
  id: string;
  updatedAt: number;
  seedCount: number; // papers found in OpenAlex
  paperCount?: number; // papers in the scope
  keywords?: string[]; // keywords extracted from the scope's papers
  badDoi?: { paperId: string; doi: string; oaTitle: string }[]; // DOI points to a different paper
  related: RecItem[];
  latest: RecItem[];
  dismissed: string[]; // OpenAlex ids the user is not interested in
  done?: string[]; // OpenAlex ids the user has finished with (removed from the list)
}

class RRDatabase extends Dexie {
  papers!: Table<Paper, string>;
  files!: Table<PaperFile, string>;
  collections!: Table<Collection, string>;
  annotations!: Table<Annotation, string>;
  topicFolders!: Table<TopicFolder, string>;
  topics!: Table<Topic, string>;
  topicItems!: Table<TopicItem, string>;
  topicDocs!: Table<TopicDoc, string>;
  recommendations!: Table<Recommendation, string>;
  questions!: Table<ResearchQuestion, string>;
  questionLinks!: Table<QuestionLink, string>;
  questionNets!: Table<QuestionNet, string>;
  boardCards!: Table<BoardCard, string>;
  boardEdges!: Table<BoardEdge, string>;
  cards!: Table<Card, string>;
  cardLinks!: Table<CardLink, string>;
  cardTypes!: Table<CardType, string>;
  ocrPages!: Table<OcrPage, string>;
  netFolders!: Table<NetFolder, string>;
  cardImages!: Table<CardImage, string>;
  sheets!: Table<Sheet, string>;
  sheetRows!: Table<SheetRow, string>;

  constructor() {
    super('research-review');
    this.version(1).stores({
      papers: 'id, title, year, addedAt, citeKey, doi, *tags, *collectionIds',
      files: 'paperId',
      collections: 'id, parentId',
      annotations: 'id, paperId, page',
      topicFolders: 'id, parentId',
      topics: 'id, folderId',
      topicItems: 'id, topicId, paperId, annotationId, categoryId',
      topicDocs: 'id, topicId',
    });
    this.version(2).stores({ recommendations: 'id' });
    this.version(3).stores({ questions: 'id, parentId', questionLinks: 'id, questionId, paperId' });
    this.version(4).stores({ questionNets: 'id' });
    this.version(5).stores({ boardCards: 'id, netId', boardEdges: 'id, netId' });
    this.version(6).stores({ cards: 'id, kind, paperId', cardLinks: 'id, from, to' });
    this.version(7).stores({ cardTypes: 'id' });
    this.version(8).stores({ ocrPages: 'id, paperId' });
    this.version(9).stores({ netFolders: 'id, parentId' });
    this.version(10).stores({ cardImages: 'id' });
    this.version(11).stores({ sheets: 'id', sheetRows: 'id, sheetId, paperId' });
  }
}

export const db = new RRDatabase();

// ---- change feed: lets the desktop app mirror every write to the local library folder ----
export type MutationEvent =
  | { table: string; type: 'put'; values: Record<string, unknown>[] }
  | { table: string; type: 'delete'; keys: string[] }
  | { table: string; type: 'deleteRange' };
let mutationListener: ((e: MutationEvent) => void) | null = null;
export function setMutationListener(fn: ((e: MutationEvent) => void) | null) {
  mutationListener = fn;
}
db.use({
  stack: 'dbcore',
  name: 'rr-mirror',
  create(down) {
    return {
      ...down,
      table(name) {
        const t = down.table(name);
        return {
          ...t,
          mutate: async (req) => {
            const res = await t.mutate(req);
            if (mutationListener) {
              if (req.type === 'add' || req.type === 'put') mutationListener({ table: name, type: 'put', values: req.values as Record<string, unknown>[] });
              else if (req.type === 'delete') mutationListener({ table: name, type: 'delete', keys: req.keys as string[] });
              else if (req.type === 'deleteRange') mutationListener({ table: name, type: 'deleteRange' });
            }
            return res;
          },
        };
      },
    };
  },
});

if (navigator.storage?.persist) {
  navigator.storage.persist().catch(() => {});
}
