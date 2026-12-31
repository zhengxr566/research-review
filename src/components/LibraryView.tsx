import { addToSheet, promptNewSheet } from '../lib/sheets';
import { useLiveQuery } from 'dexie-react-hooks';
import { isDesktop, libraryFolder } from '../lib/storage';
import { useMemo, useRef, useState } from 'react';
import { db, type Paper } from '../db';
import { attachPaper, createCard, defaultKind, freeSpot, kindLabel, placeCard } from '../lib/cards';
import {
  addManualPaper,
  addPapersToCollection,
  addPapersToTopic,
  deletePapers,
  downloadBlob,
  downloadPdfs,
  importBibTeX,
  importPdfFiles,
  refreshMetadata,
  removePapersFromCollection,
  renewKeys,
  staleKeys,
  updatePaper,
} from '../lib/actions';
import { authorShort, paperType, PAPER_TYPES, toBibTeX, toRIS, typeLabel } from '../lib/citation';
import { lookupDOI } from '../lib/crossref';
import { askForm, confirmDialog, useMenu, useStore } from '../store';
import PaperDetails from './PaperDetails';
import { DT_PAPERS } from './Sidebar';
import Icon from './Icon';
import { headDrag } from '../lib/headDrag';
import { t } from '../i18n';

type SortKey = 'title' | 'authors' | 'year' | 'journal' | 'doi' | 'volume' | 'addedAt' | 'lastOpenedAt' | 'type' | 'colls';

/** Table columns; widths and visibility can be changed by the user and are remembered */
type ColKey = SortKey;
interface Col {
  key: ColKey;
  label: () => string;
  cls: string;
  width: number;
  min: number;
}
const COLS: Col[] = [
  { key: 'authors', label: () => t('作者'), cls: 'c-auth', width: 150, min: 60 },
  { key: 'title', label: () => t('标题'), cls: 'c-title', width: 0, min: 120 },
  { key: 'year', label: () => t('年份'), cls: 'c-year', width: 62, min: 44 },
  { key: 'lastOpenedAt', label: () => t('阅读时间'), cls: 'c-date', width: 118, min: 60 },
  { key: 'type', label: () => t('类型'), cls: 'c-type', width: 78, min: 44 },
  { key: 'colls', label: () => t('文献集'), cls: 'c-coll', width: 130, min: 50 },
  { key: 'journal', label: () => t('期刊'), cls: 'c-jour', width: 180, min: 60 },
  { key: 'volume', label: () => t('卷(期)'), cls: 'c-vol', width: 80, min: 44 },
  { key: 'doi', label: () => 'DOI', cls: 'c-doi', width: 190, min: 60 },
  { key: 'addedAt', label: () => t('添加时间'), cls: 'c-date', width: 96, min: 60 },
];
const DEFAULT_WIDTHS: Record<string, number> = Object.fromEntries(COLS.map((c) => [c.key, c.width]));
const DEFAULT_HIDDEN: ColKey[] = ['volume', 'doi'];
function loadWidths(): Record<string, number> {
  try {
    return { ...DEFAULT_WIDTHS, ...JSON.parse(localStorage.getItem('rr.colW') || '{}') };
  } catch {
    return { ...DEFAULT_WIDTHS };
  }
}
function loadHidden(): ColKey[] {
  try {
    const v = localStorage.getItem('rr.colHidden');
    return v ? JSON.parse(v) : DEFAULT_HIDDEN;
  } catch {
    return DEFAULT_HIDDEN;
  }
}
/** the columns in the user's order; one that is new since then goes behind the column it follows by default */
function loadOrder(): ColKey[] {
  const all = COLS.map((c) => c.key);
  let keys: ColKey[] = [];
  try {
    keys = [...new Set(JSON.parse(localStorage.getItem('rr.colOrder') || '[]') as ColKey[])].filter((k) => all.includes(k));
  } catch {
    /* default */
  }
  if (!keys.length) return all;
  all.forEach((k, i) => keys.includes(k) || keys.splice(i ? keys.indexOf(all[i - 1]) + 1 : 0, 0, k));
  return keys;
}

export default function LibraryView() {
  // the details column can be collapsed to an edge tab, like the card panel (gives the list the whole width on a tablet)
  const [detailsHidden, setDetailsHidden] = useState(() => localStorage.getItem('rr.libDetails') === '0');
  const hideDetails = (v: boolean) => (localStorage.setItem('rr.libDetails', v ? '0' : '1'), setDetailsHidden(v));
  const view = useStore((s) => s.view);
  const filter = view.kind === 'library' ? view.filter : { kind: 'all' as const };
  const selected = useStore((s) => s.selectedPaperIds);
  const setSelected = useStore((s) => s.setSelected);
  const openPaper = useStore((s) => s.openPaper);
  const setStatus = useStore((s) => s.setStatus);
  const showMenu = useMenu((s) => s.show);
  const papers = useLiveQuery(() => db.papers.toArray(), []) ?? [];
  const collections = useLiveQuery(() => db.collections.toArray(), []) ?? [];
  const topics = useLiveQuery(() => db.topics.toArray(), []) ?? [];
  const sheets = (useLiveQuery(() => db.sheets.toArray(), []) ?? []).sort((a, b) => a.order - b.order);
  const [query, setQuery] = useState('');
  const [fullText, setFullText] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>(() => {
    const [key, dir] = (localStorage.getItem('rr.libSort') || '').split(' ');
    return COLS.some((c) => c.key === key) ? { key: key as SortKey, dir: dir === '1' ? 1 : -1 } : { key: 'addedAt', dir: -1 };
  });
  const sortBy = (key: SortKey) => {
    // times start with the latest
    const dir = sort.key === key ? (-sort.dir as 1 | -1) : key === 'lastOpenedAt' || key === 'addedAt' ? -1 : 1;
    localStorage.setItem('rr.libSort', key + ' ' + dir);
    setSort({ key, dir });
  };
  const [dragOver, setDragOver] = useState(false);
  const [widths, setWidths] = useState(loadWidths);
  const [hidden, setHidden] = useState(loadHidden);
  const [order, setOrder] = useState(loadOrder);
  const cols = order.filter((k) => !hidden.includes(k)).map((k) => COLS.find((c) => c.key === k)!);
  const [colMove, setColMove] = useState<{ key: ColKey; to: number } | null>(null);
  const colMoved = useRef(false); // the click at the end of a drag does not sort
  const wrapRef = useRef<HTMLDivElement>(null);
  const colDown = (e: React.PointerEvent, c: Col) => {
    colMoved.current = false;
    const row = (e.currentTarget as HTMLElement).parentElement!, wrap = wrapRef.current!;
    let to = -1;
    headDrag(e, {
      start: () => (colMoved.current = true),
      place: (x) => {
        const ths = [...row.children].slice(3); // after the three icons
        to = ths.findIndex((h) => { const r = h.getBoundingClientRect(); return x < r.left + r.width / 2; });
        if (to < 0) to = ths.length;
        setColMove({ key: c.key, to });
      },
      scroll: (x) => {
        const b = wrap.getBoundingClientRect(), d = x > b.right - 40 ? 14 : x < b.left + 40 ? -14 : 0, was = wrap.scrollLeft;
        wrap.scrollLeft += d;
        return wrap.scrollLeft !== was;
      },
      drop: () => {
        const from = cols.indexOf(c), before = cols[to]?.key, after = cols[cols.length - 1].key;
        if (to < 0 || to === from || to === from + 1) return;
        const next = order.filter((k) => k !== c.key); // hidden columns keep their places
        next.splice(before ? next.indexOf(before) : next.indexOf(after) + 1, 0, c.key);
        localStorage.setItem('rr.colOrder', JSON.stringify(next));
        setOrder(next);
      },
      off: () => setColMove(null),
    });
  };
  const saveWidths = (n: Record<string, number>) => (localStorage.setItem('rr.colW', JSON.stringify(n)), n);
  const toggleCol = (k: ColKey) => {
    const next = hidden.includes(k) ? hidden.filter((x) => x !== k) : [...hidden, k];
    setHidden(next);
    localStorage.setItem('rr.colHidden', JSON.stringify(next));
  };
  const startResize = (e: React.MouseEvent, c: Col) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX;
    const w0 = (e.currentTarget as HTMLElement).parentElement!.getBoundingClientRect().width;
    document.body.classList.add('col-resizing');
    const move = (ev: MouseEvent) => setWidths((s) => ({ ...s, [c.key]: Math.max(c.min, Math.round(w0 + ev.clientX - x0)) }));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.classList.remove('col-resizing');
      setWidths((s) => saveWidths({ ...s }));
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const headerMenu = (e: React.MouseEvent) =>
    document.body.classList.contains('col-moving') ? e.preventDefault() : // a held finger drags
    showMenu(e, [
      ...order.filter((k) => k !== 'title').map((k) => COLS.find((c) => c.key === k)!).map((c) => ({ label: (hidden.includes(c.key) ? '　 ' : '✓ ') + c.label(), onClick: () => toggleCol(c.key) })),
      { divider: true, label: '' },
      { label: t('恢复默认列宽'), onClick: () => setWidths(saveWidths({ ...DEFAULT_WIDTHS })) },
      { label: t('恢复默认列顺序'), onClick: () => (localStorage.removeItem('rr.colOrder'), setOrder(loadOrder())) },
    ]);
  const fileInput = useRef<HTMLInputElement>(null);
  const bibInput = useRef<HTMLInputElement>(null);
  const lastClicked = useRef<string | null>(null);

  const collectionId = filter.kind === 'collection' ? filter.id : null;
  /** a collection's name with its parents, e.g. 「都市 / 景観」 */
  const collPath = (id: string | null): string => {
    const c = collections.find((x) => x.id === id);
    return c ? (c.parentId ? collPath(c.parentId) + ' / ' : '') + c.name : '';
  };
  const collNames = (p: Paper) => p.collectionIds.map((id) => collections.find((c) => c.id === id)?.name).filter(Boolean).join('、');
  const title =
    filter.kind === 'all' ? t('全部文献')
    : filter.kind === 'recent' ? t('最近添加')
    : filter.kind === 'favorites' ? t('收藏')
    : filter.kind === 'unsorted' ? t('未归类')
    : filter.kind === 'tag' ? t('标签 #{tag}', { tag: filter.tag })
    : collections.find((c) => c.id === filter.id)?.name ?? t('文献集');

  const rows = useMemo(() => {
    let list = papers;
    if (filter.kind === 'favorites') list = list.filter((p) => p.favorite);
    else if (filter.kind === 'unsorted') list = list.filter((p) => !p.collectionIds.length);
    else if (filter.kind === 'collection') list = list.filter((p) => p.collectionIds.includes(filter.id));
    else if (filter.kind === 'tag') list = list.filter((p) => p.tags.includes(filter.tag));
    else if (filter.kind === 'recent') list = list.filter((p) => Date.now() - p.addedAt < 14 * 864e5);
    const q = query.trim().toLowerCase();
    if (q) {
      const terms = q.split(/\s+/);
      list = list.filter((p) => {
        const hay = [p.title, p.authors.join(' '), p.journal, p.year, p.tags.join(' '), p.keywords.join(' '), p.abstract, p.doi, p.notes, fullText ? (p.fullText ?? '') + ' ' + (p.ocrText ?? '') : '']
          .join(' ')
          .toLowerCase();
        return terms.every((t) => hay.includes(t));
      });
    }
    const val = (p: Paper) =>
      sort.key === 'authors' ? (p.authors[0] ?? '').toLowerCase()
      : sort.key === 'year' ? p.year ?? 0
      : sort.key === 'addedAt' ? p.addedAt
      : sort.key === 'lastOpenedAt' ? p.lastOpenedAt ?? (sort.dir === 1 ? Infinity : 0) // never opened: last either way
      : sort.key === 'type' ? PAPER_TYPES.indexOf(paperType(p))
      : sort.key === 'colls' ? collNames(p) || '\uffff'
      : ((p[sort.key] as string) ?? '').toLowerCase();
    return [...list].sort((a, b) => (val(a) > val(b) ? sort.dir : val(a) < val(b) ? -sort.dir : 0));
  }, [papers, filter, query, fullText, sort, collections]);

  const onRowClick = (e: React.MouseEvent, id: string) => {
    if (e.shiftKey && lastClicked.current) {
      const a = rows.findIndex((r) => r.id === lastClicked.current);
      const b = rows.findIndex((r) => r.id === id);
      const [s, t] = a < b ? [a, b] : [b, a];
      setSelected(rows.slice(s, t + 1).map((r) => r.id));
    } else if (e.ctrlKey || e.metaKey) {
      setSelected(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
      lastClicked.current = id;
    } else {
      setSelected([id]);
      lastClicked.current = id;
    }
  };

  const doImport = async (files: File[]) => {
    const ids = await importPdfFiles(files, collectionId, setStatus);
    if (ids.length) setSelected(ids);
    setStatus(ids.length ? t('已导入 {n} 篇文献', { n: ids.length }) : t('没有找到 PDF 文件'));
    setTimeout(() => setStatus(''), 3000);
  };

  const addManual = async () => {
    const r = await askForm(t('手动添加文献'), [
      { key: 'doi', label: t('DOI（填写后自动获取其他信息）'), placeholder: '10.xxxx/xxxxx' },
      { key: 'type', label: t('类型'), type: 'select', value: 'article', options: PAPER_TYPES.map((k) => ({ value: k, label: typeLabel(k) })) },
      { key: 'title', label: t('标题') },
      { key: 'authors', label: t('作者（用 ; 分隔，格式 姓, 名）'), placeholder: 'Smith, John; Wang, Li' },
      { key: 'year', label: t('年份') },
      { key: 'journal', label: t('期刊 / 出版物') },
    ], t('添加'));
    if (!r) return;
    let meta: Partial<Paper> = {
      title: r.title,
      authors: r.authors ? r.authors.split(';').map((s) => s.trim()).filter(Boolean) : [],
      year: r.year ? parseInt(r.year) || undefined : undefined,
      journal: r.journal || undefined,
      doi: r.doi || undefined,
      type: r.type && !(r.doi && r.type === 'article') ? r.type : undefined, // with a DOI and the default kind, CrossRef says what it is
      collectionIds: collectionId ? [collectionId] : [],
    };
    if (r.doi) {
      setStatus(t('正在查询 DOI …'));
      try {
        const cr = await lookupDOI(r.doi);
        if (cr) meta = { ...cr, ...Object.fromEntries(Object.entries(meta).filter(([, v]) => v && (!Array.isArray(v) || v.length))) };
      } catch {
        /* ignore */
      }
      setStatus('');
    }
    const id = await addManualPaper(meta);
    setSelected([id]);
  };

  const exportSel = (fmt: 'bib' | 'ris') => {
    const list = (selected.length ? papers.filter((p) => selected.includes(p.id)) : rows);
    const text = list.map(fmt === 'bib' ? toBibTeX : toRIS).join('\n\n');
    downloadBlob(new Blob([text], { type: 'text/plain' }), `references.${fmt}`);
  };

  const putInSheet = async (sheetId: string, ids: string[]) => {
    const n = await addToSheet(sheetId, ids);
    setStatus(n ? t('已加入整理表 {n} 篇', { n }) : t('已经在这张表里了'));
    setTimeout(() => setStatus(''), 2000);
  };
  const rowMenu = (e: React.MouseEvent, p: Paper) => {
    const ids = selected.includes(p.id) ? selected : [p.id];
    if (!selected.includes(p.id)) setSelected([p.id]);
    showMenu(e, [
      { label: t('打开'), onClick: () => openPaper(p.id), disabled: !p.hasFile },
      ...(isDesktop && p.hasFile ? [{ label: t('在文件夹中显示 PDF'), onClick: () => libraryFolder.showPdf(p.id) }] : []),
      ...(papers.some((x) => ids.includes(x.id) && x.hasFile)
        ? [{ label: ids.length > 1 ? t('下载 PDF（{n} 篇）', { n: papers.filter((x) => ids.includes(x.id) && x.hasFile).length }) : t('下载 PDF'), onClick: () => downloadPdfs(papers.filter((x) => ids.includes(x.id))) }]
        : []),
      { label: p.favorite ? t('取消收藏') : t('收藏'), onClick: () => ids.forEach((id) => updatePaper(id, { favorite: !p.favorite })) },
      { label: p.read ? t('标为未读') : t('标为已读'), onClick: () => ids.forEach((id) => updatePaper(id, { read: !p.read })) },
      {
        // a paper can be in several collections at once: one record, one PDF, the same annotations everywhere
        label: t('文献集（可同时放入多个）'),
        submenu: collections.length
          ? [...collections]
              .sort((a, b) => collPath(a.id).localeCompare(collPath(b.id)))
              .map((c) => {
                const all = ids.every((id) => papers.find((x) => x.id === id)?.collectionIds.includes(c.id));
                return { label: (all ? '✓ ' : '　 ') + collPath(c.id), onClick: () => (all ? removePapersFromCollection(ids, c.id) : addPapersToCollection(ids, c.id)) };
              })
          : [{ label: t('（暂无文献集）'), disabled: true }],
      },
      {
        label: t('加入主题库'),
        submenu: topics.length ? topics.map((t) => ({ label: t.name, onClick: () => addPapersToTopic(t.id, ids) })) : [{ label: t('（暂无主题库）'), disabled: true }],
      },
      {
        label: t('加入整理表'),
        submenu: [
          ...sheets.map((s) => ({ label: s.name, onClick: () => putInSheet(s.id, ids) })),
          { label: t('＋ 新建整理表…'), onClick: async () => { const id = await promptNewSheet(); if (id) await putInSheet(id, ids); } },
        ],
      },
      {
        label: t('加入卡片…'),
        onClick: async () => {
          const targets = (await db.cards.toArray()).filter((c) => c.kind !== 'source').sort((x, y) => y.updatedAt - x.updatedAt);
          const r = await askForm(
            ids.length > 1 ? t('把 {n} 篇论文连到卡片', { n: ids.length }) : t('加入卡片'),
            [
              { key: 'c', label: t('卡片'), type: 'select', value: targets[0]?.id ?? '__new__', options: [...targets.map((c) => ({ value: c.id, label: `[${kindLabel(c.kind)}] ${c.title || t('（无标题）')}` })), { value: '__new__', label: t('＋ 新卡片（在下面填写）') }] },
              { key: 'text', label: t('新卡片标题（选了「新卡片」时填写）'), placeholder: t('卡片标题，例如：街路景观的连续性') },
            ],
            t('添加'),
          );
          if (!r) return;
          let cid = r.c;
          if (cid === '__new__') {
            if (!r.text?.trim()) return;
            cid = await createCard(defaultKind(), r.text.trim());
            const net = useStore.getState().qNet;
            const s = await freeSpot(net, defaultKind());
            await placeCard(net, cid, s.x, s.y);
          }
          for (const id of ids) {
            const p = await db.papers.get(id);
            if (p) await attachPaper(p, cid);
          }
          setStatus(t('已连到卡片'));
          setTimeout(() => setStatus(''), 2000);
        },
      },
      ...(collectionId ? [{ label: t('从此文献集移除'), onClick: () => removePapersFromCollection(ids, collectionId) }] : []),
      {
        label: t('联网更新文献信息（DOI、年份、期刊…）'),
        onClick: async () => {
          const n = await refreshMetadata(ids, setStatus);
          setStatus(t('已更新 {n}/{m} 篇', { n, m: ids.length }));
          setTimeout(() => setStatus(''), 3000);
        },
      },
      {
        label: t('按作者和年份更新引用键…'),
        onClick: async () => {
          const list = await staleKeys(ids);
          if (!list.length) {
            setStatus(t('引用键已经和作者、年份一致'));
            setTimeout(() => setStatus(''), 3000);
          } else if (await confirmDialog(t('更新引用键'), t('更新 {n} 个引用键？Memo 和论文里的引用会一起更新；在别处用过旧键的（Word、LaTeX）需要重新导出 BibTeX。', { n: list.length }) + '\n\n' + list.slice(0, 10).map((k) => k.from + ' → ' + k.to).join('\n') + (list.length > 10 ? '\n…' : ''), t('更新'), false)) await renewKeys(list);
        },
      },
      { label: t('导出 BibTeX'), onClick: () => downloadBlob(new Blob([papers.filter((x) => ids.includes(x.id)).map(toBibTeX).join('\n\n')]), 'references.bib') },
      { divider: true, label: '' },
      {
        label: t('删除 {n} 篇文献', { n: ids.length }),
        danger: true,
        onClick: async () => {
          // in a collection, say plainly that deleting removes the paper from every collection, not just this one
          const elsewhere = collectionId && ids.some((id) => (papers.find((x) => x.id === id)?.collectionIds.length ?? 0) > 1);
          const msg = t('确定删除选中的 {n} 篇文献？其 PDF、批注以及主题库中的相关摘录也会被删除，且无法恢复。', { n: ids.length });
          if (await confirmDialog(t('删除文献'), elsewhere ? msg + '\n\n' + t('其中有文献也在其他文献集里，删除后在所有文献集中都会消失。只想从这个文献集拿掉，请用「从此文献集移除」。') : msg)) {
            await deletePapers(ids);
            setSelected([]);
          }
        },
      },
    ]);
  };

  const th = (c: Col, i: number) => (
    <th
      key={c.key}
      className={c.cls + (colMove?.key === c.key ? ' moving' : '') + (colMove?.to === i ? ' drop-l' : colMove?.to === cols.length && i === cols.length - 1 ? ' drop-r' : '')}
      onPointerDown={(e) => colDown(e, c)}
      onClick={() => !colMoved.current && sortBy(c.key)}
      title={(c.key === 'lastOpenedAt' ? t('最近一次打开阅读的时间') + '\n' : '') + t('点击排序，按住拖动可换位置，右键选择显示哪些列')}
    >
      <span className="th-label">{c.label()} {sort.key === c.key ? (sort.dir === 1 ? '▲' : '▼') : ''}</span>
      {c.key !== 'title' && (
        <span
          className="col-resize"
          title={t('拖动调整列宽，双击恢复')}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => startResize(e, c)}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => (e.stopPropagation(), setWidths((s) => saveWidths({ ...s, [c.key]: c.width })))}
        />
      )}
    </th>
  );
  const cell = (c: Col, p: Paper) => {
    switch (c.key) {
      case 'authors':
        return <td key={c.key} className="c-auth" title={p.authors.join('; ')}>{authorShort(p)}</td>;
      case 'title':
        return (
          <td key={c.key} className={'c-title' + (p.read ? '' : ' bold')} title={p.title}>
            {p.title}
            {p.tags.length > 0 && <span className="row-tags">{p.tags.map((t) => <span key={t} className="tag sm">#{t}</span>)}</span>}
          </td>
        );
      case 'year':
        return <td key={c.key} className="c-year">{p.year ?? ''}</td>;
      case 'journal':
        return <td key={c.key} className="c-jour" title={p.journal}>{p.journal ?? ''}</td>;
      case 'volume':
        return <td key={c.key} className="c-vol">{p.volume ?? ''}{p.issue ? `(${p.issue})` : ''}</td>;
      case 'doi':
        return <td key={c.key} className="c-doi" title={p.doi}>{p.doi ?? ''}</td>;
      case 'type':
        return <td key={c.key} className="c-type">{typeLabel(paperType(p))}</td>;
      case 'colls':
        return <td key={c.key} className="c-coll" title={p.collectionIds.map(collPath).filter(Boolean).join('\n')}>{collNames(p)}</td>;
      case 'lastOpenedAt':
        return <td key={c.key} className="c-date" title={p.lastOpenedAt ? new Date(p.lastOpenedAt).toLocaleString() : undefined}>{p.lastOpenedAt ? new Date(p.lastOpenedAt).toLocaleDateString() : ''}</td>;
      default:
        return <td key={c.key} className="c-date">{new Date(p.addedAt).toLocaleDateString()}</td>;
    }
  };

  const detailPaper = selected.length === 1 ? papers.find((p) => p.id === selected[0]) : undefined;

  return (
    <div className="library">
      <div
        className={'lib-main' + (dragOver ? ' dragover' : '')}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) (e.preventDefault(), setDragOver(true));
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          setDragOver(false);
          doImport([...e.dataTransfer.files]);
        }}
      >
        <div className="toolbar">
          <h2>{title}</h2>
          <button className="primary" data-tour="add-pdf" onClick={() => fileInput.current?.click()}><Icon name="plus" size={14} /> {t('添加 PDF')}</button>
          <button onClick={addManual}>{t('手动录入')}</button>
          <button
            onClick={(e) =>
              showMenu(e, [
                { label: t('导入 BibTeX…'), onClick: () => bibInput.current?.click() },
                { divider: true, label: '' },
                { label: selected.length ? t('导出选中 {n} 篇为 BibTeX', { n: selected.length }) : t('导出当前列表为 BibTeX'), onClick: () => exportSel('bib') },
                { label: selected.length ? t('导出选中 {n} 篇为 RIS', { n: selected.length }) : t('导出当前列表为 RIS'), onClick: () => exportSel('ris') },
              ])
            }
          >
            {t('导入 / 导出')} <Icon name="chevronDown" size={12} />
          </button>
          <div className="spacer" />
          <div className="search-box"><Icon name="search" size={14} /><input className="search" placeholder={t('搜索标题、作者、标签…')} value={query} onChange={(e) => setQuery(e.target.value)} /></div>
          <label className="chk" title={t('同时搜索 PDF 全文')}>
            <input type="checkbox" checked={fullText} onChange={(e) => setFullText(e.target.checked)} />{t('全文')}
          </label>
          <input ref={fileInput} type="file" accept="application/pdf,.pdf" multiple hidden onChange={(e) => { doImport([...(e.target.files ?? [])]); e.target.value = ''; }} />
          <input
            ref={bibInput}
            type="file"
            accept=".bib,.txt"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) {
                const n = await importBibTeX(await f.text(), collectionId);
                setStatus(t('已从 BibTeX 导入 {n} 条', { n }));
                setTimeout(() => setStatus(''), 3000);
              }
            }}
          />
        </div>
        <div className="table-wrap" data-tour="library" ref={wrapRef}>
          <table className="paper-table" style={{ minWidth: 102 + 260 + cols.reduce((s, c) => s + (c.key === 'title' ? 0 : widths[c.key] ?? c.width), 0) }}>
            <colgroup>
              <col style={{ width: 34 }} />
              <col style={{ width: 34 }} />
              <col style={{ width: 34 }} />
              {cols.map((c) => <col key={c.key} style={c.key === 'title' ? undefined : { width: widths[c.key] ?? c.width }} />)}
            </colgroup>
            <thead onContextMenu={headerMenu} title={t('右键选择显示哪些列')}>
              <tr>
                <th className="c-ico"><Icon name="star" size={13} /></th>
                <th className="c-ico"><span className="dot unread" /></th>
                <th className="c-ico"><Icon name="paperclip" size={13} /></th>
                {cols.map(th)}
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr
                  key={p.id}
                  className={selected.includes(p.id) ? 'sel' : ''}
                  onClick={(e) => onRowClick(e, p.id)}
                  onDoubleClick={() => p.hasFile && openPaper(p.id)}
                  onContextMenu={(e) => rowMenu(e, p)}
                  draggable
                  onDragStart={(e) => {
                    const ids = selected.includes(p.id) ? selected : [p.id];
                    e.dataTransfer.setData(DT_PAPERS, JSON.stringify(ids));
                    e.dataTransfer.effectAllowed = 'copy';
                  }}
                >
                  <td className="c-ico" onClick={(e) => (e.stopPropagation(), updatePaper(p.id, { favorite: !p.favorite }))}>
                    <span className={'star' + (p.favorite ? ' on' : '')}><Icon name={p.favorite ? 'starFill' : 'star'} size={14} /></span>
                  </td>
                  <td className="c-ico" onClick={(e) => (e.stopPropagation(), updatePaper(p.id, { read: !p.read }))} title={p.read ? t('已读') : t('未读')}>
                    <span className={'dot' + (p.read ? '' : ' unread')} />
                  </td>
                  <td className="c-ico">{p.hasFile ? <Icon name="fileText" size={14} className="faint" /> : ''}</td>
                  {cols.map((c) => cell(c, p))}
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && (
            <div className="empty-big">
              <div className="big"><Icon name="library" size={40} /></div>
              <p>{papers.length ? t('没有匹配的文献') : t('把 PDF 文件拖到这里，或点击「添加 PDF」开始建立文献库')}</p>
            </div>
          )}
        </div>
        <div className="lib-foot">{t('{n} 篇', { n: rows.length })} {selected.length > 1 ? '· ' + t('已选 {n} 篇（可拖到左侧文献集或主题库）', { n: selected.length }) : ''}</div>
      </div>
      {detailsHidden ? (
        <div className="qv-rail lib-rail" title={t('展开右侧面板')} onClick={() => hideDetails(false)}>
          <Icon name="chevronLeft" size={14} />
        </div>
      ) : (
        <PaperDetails paper={detailPaper} multi={selected.length > 1 ? selected.length : 0} onHide={() => hideDetails(true)} />
      )}
    </div>
  );
}
