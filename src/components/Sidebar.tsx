import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { db, type Collection, type QuestionNet, type Sheet, type Topic } from '../db';
import {
  addPapersToCollection,
  addPapersToTopic,
  createCollection,
  createTopic,
  deleteCollection,
  deleteTopic,
  updateTopic,
} from '../lib/actions';
import { ensureNets, promptDeleteNet, promptNewNet, promptRenameNet } from '../lib/questions';
import { addToSheet, promptDeleteSheet, promptNewSheet, promptRenameSheet } from '../lib/sheets';
import { fileItem, moveTheme, promptDeleteTheme, promptNewTheme, promptRenameTheme, themeMenu, themeOf, useThemes, type ItemKind, type Theme } from '../lib/themes';
import { createSampleNet } from '../lib/sampleNet';
import { askText, confirmDialog, useMenu, useStore, type LibraryFilter, type MenuItem } from '../store';
import Icon from './Icon';
import { t } from '../i18n';

const DT_PAPERS = 'application/x-rr-papers';
const DT_ITEM = 'application/x-rr-item'; // a network, table or topic library: 'net:…', 'sheet:…', 'topic:…'
const DT_THEME = 'application/x-rr-theme';

export { DT_PAPERS };

function sameFilter(a: LibraryFilter, b: LibraryFilter) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export default function Sidebar() {
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const showMenu = useMenu((s) => s.show);
  const collections = useLiveQuery(() => db.collections.toArray(), []) ?? [];
  const topics = useLiveQuery(() => db.topics.toArray(), []) ?? [];
  const papers = useLiveQuery(() => db.papers.toArray(), []) ?? [];
  const allCards = useLiveQuery(() => db.cards.toArray(), []) ?? [];
  const cardMap = new Map(allCards.map((c) => [c.id, c]));
  const placedCards = useLiveQuery(() => db.boardCards.toArray(), []) ?? [];
  const nets = (useLiveQuery(() => db.questionNets.toArray(), []) ?? []).sort((a, b) => a.order - b.order);
  const qNet = useStore((s) => s.qNet);
  const themes = useThemes();
  const sheets = (useLiveQuery(() => db.sheets.toArray(), []) ?? []).sort((a, b) => a.order - b.order);
  const sheetSizes = useLiveQuery(async () => { const m = new Map<string, number>(); for (const k of (await db.sheetRows.orderBy('sheetId').keys()) as string[]) m.set(k, (m.get(k) ?? 0) + 1); return m; }, []);
  /** what can be made in a theme (or outside them all) */
  const newItems = (folderId: string | null): MenuItem[] => [
    { label: t('新建卡片网络…'), onClick: async () => { if (await promptNewNet(folderId)) setView({ kind: 'questions' }); } },
    { label: t('新建整理表…'), onClick: async () => { const id = await promptNewSheet(folderId); if (id) setView({ kind: 'sheet', id }); } },
    { label: t('新建主题库（收集摘录）…'), onClick: async () => { const n = await askText(t('新建主题库')); if (n) setView({ kind: 'topic', topicId: await createTopic(n, folderId) }); } },
  ];
  useEffect(() => void ensureNets(), [nets.length]);
  const setQNet = useStore((s) => s.setQNet);
  // which networks are unfolded (and whether the whole section is), remembered between visits
  const [netOpen, setNetOpenState] = useState<Record<string, boolean>>(() => JSON.parse(localStorage.getItem('rr.sideNets') || '{}'));
  const toggleNet = (id: string) =>
    setNetOpenState((o) => {
      const n = { ...o, [id]: !o[id] };
      localStorage.setItem('rr.sideNets', JSON.stringify(n));
      return n;
    });
  const tags = [...new Set(papers.flatMap((p) => p.tags))].sort();
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const libItem = (filter: LibraryFilter, label: string, icon: string, count?: number) => {
    const active = view.kind === 'library' && sameFilter(view.filter, filter);
    return (
      <div className={'nav-item' + (active ? ' active' : '')} onClick={() => setView({ kind: 'library', filter })}>
        <span className="ico"><Icon name={icon} size={15} /></span>
        <span className="lbl">{label}</span>
        {count !== undefined && <span className="cnt">{count}</span>}
      </div>
    );
  };

  const toggle = (id: string) => setCollapsed((c) => ({ ...c, [id]: !c[id] }));

  // ---------- research themes: networks, tables and topic libraries together ----------
  const renderNet = (n: QuestionNet, depth: number) => {
              const here = placedCards
                .filter((b) => b.netId === n.id && b.ref.startsWith('c:'))
                .sort((x, y) => x.x - y.x || x.y - y.y)
                .map((b) => cardMap.get(b.ref.slice(2)))
                .filter((c): c is NonNullable<typeof c> => !!c);
              const shown = here.filter((c) => c.kind !== 'source');
              const open = !!netOpen[n.id];
              const active = view.kind === 'questions' && !view.dataset && qNet === n.id;
              return (
                <div key={n.id}>
                  <div
                    className={'nav-item' + (active && !view.focus ? ' active' : '')}
                    draggable
                    onDragStart={(e) => (e.stopPropagation(), e.dataTransfer.setData(DT_ITEM, 'net:' + n.id))}
                    style={{ paddingLeft: 12 + depth * 14 }}
                    onClick={() => (setQNet(n.id), setView({ kind: 'questions' }))}
                    onDoubleClick={() => toggleNet(n.id)}
                    onContextMenu={(e) =>
                      showMenu(e, [
                        { label: t('重命名'), onClick: () => promptRenameNet(n.id, n.name) },
                        { label: t('归入研究主题'), submenu: themeMenu('net', n.id, n.folderId, themes) },
                        { label: t('添加示例网络（日语，展示所有功能）'), onClick: async () => (setQNet(await createSampleNet()), setView({ kind: 'questions' })) },
                        { divider: true, label: '' },
                        { label: t('删除这个网络…'), danger: true, disabled: nets.length < 2, onClick: () => promptDeleteNet(n.id, n.name) },
                      ])
                    }
                    title={n.name}
                  >
                    <span className="caret" onClick={(e) => (e.stopPropagation(), toggleNet(n.id))}>
                      {shown.length ? <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} /> : null}
                    </span>
                    <span className="ico"><Icon name={n.map ? 'globe' : 'network'} size={15} /></span>
                    <span className="lbl">{n.name}</span>
                    <span className="cnt">{here.length || ''}</span>
                  </div>
                  {open &&
                    shown.map((c) => (
                      <div
                        key={c.id}
                        className={'nav-item side-q ' + c.kind + (active && view.focus === c.id ? ' active' : '')}
                        style={{ paddingLeft: 38 + depth * 14 }}
                        onClick={() => (setQNet(n.id), setView({ kind: 'questions', focus: c.id, nonce: Date.now() }))}
                        title={c.title}
                      >
                        <span className="lbl">{c.title || t('（无标题）')}</span>
                        <span className="cnt">{c.rows.length || ''}</span>
                      </div>
                    ))}
                </div>
              );
  };
  const sheetNode = (s: Sheet, depth: number) => (
    <div
      key={s.id}
      className={'nav-item' + (view.kind === 'sheet' && view.id === s.id ? ' active' : '') + (dropTarget === 'sh:' + s.id ? ' drop' : '')}
      style={{ paddingLeft: 28 + depth * 14 }}
      draggable
      onDragStart={(e) => (e.stopPropagation(), e.dataTransfer.setData(DT_ITEM, 'sheet:' + s.id))}
      title={s.name + '\n' + t('可以把文献拖到这里')}
      onClick={() => setView({ kind: 'sheet', id: s.id })}
      onContextMenu={(e) =>
        showMenu(e, [
          { label: t('重命名'), onClick: () => promptRenameSheet(s) },
          { label: t('归入研究主题'), submenu: themeMenu('sheet', s.id, s.folderId, themes) },
          { divider: true, label: '' },
          { label: t('删除整理表'), danger: true, onClick: () => promptDeleteSheet(s) },
        ])
      }
      onDragOver={(e) => { if (e.dataTransfer.types.includes(DT_PAPERS)) (e.preventDefault(), setDropTarget('sh:' + s.id)); }}
      onDragLeave={() => setDropTarget(null)}
      onDrop={(e) => {
        setDropTarget(null);
        const ids = JSON.parse(e.dataTransfer.getData(DT_PAPERS) || '[]');
        if (ids.length) void addToSheet(s.id, ids);
      }}
    >
      <span className="ico"><Icon name="grid" size={15} /></span>
      <span className="lbl">{s.name}</span>
      <span className="cnt">{sheetSizes?.get(s.id) || ''}</span>
    </div>
  );
  const themeDrop = (id: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(DT_ITEM) && !e.dataTransfer.types.includes(DT_THEME)) return;
      e.preventDefault(), e.stopPropagation();
      setDropTarget('th:' + (id ?? 'root'));
    },
    onDragLeave: () => setDropTarget(null),
    onDrop: (e: React.DragEvent) => {
      const item = e.dataTransfer.getData(DT_ITEM), theme = e.dataTransfer.getData(DT_THEME);
      if (!item && !theme) return;
      e.stopPropagation();
      setDropTarget(null);
      if (item) void fileItem(item.slice(0, item.indexOf(':')) as ItemKind, item.slice(item.indexOf(':') + 1), id);
      else void moveTheme(themes, theme, id);
    },
  });
  /** the things in a theme, or outside them all: networks, then tables, then topic libraries */
  const within = (x: Theme | undefined) => {
    const here = (r: { folderId?: string | null }) => themeOf(themes, r.folderId) === x;
    return { nets: nets.filter(here), sheets: sheets.filter(here), topics: topics.filter(here).sort((a, b) => a.name.localeCompare(b.name)) };
  };
  const renderItems = (x: Theme | undefined, depth: number) => {
    const w = within(x);
    return <>{w.nets.map((n) => renderNet(n, depth))}{w.sheets.map((s) => sheetNode(s, depth))}{w.topics.map((k) => topicNode(k, depth))}</>;
  };
  const renderThemes = (list: Theme[], depth: number): JSX.Element[] =>
    list.map((x) => {
      const shut = !!netOpen['nf:' + x.id], w = within(x), n = w.nets.length + w.sheets.length + w.topics.length;
      return (
        <div key={x.id}>
          <div
            className={'nav-item folder theme' + (dropTarget === 'th:' + x.id ? ' drop' : '')}
            style={{ paddingLeft: 12 + depth * 14 }}
            draggable
            onDragStart={(e) => (e.stopPropagation(), e.dataTransfer.setData(DT_THEME, x.id))}
            onClick={() => toggleNet('nf:' + x.id)}
            {...themeDrop(x.id)}
            onContextMenu={(e) =>
              showMenu(e, [
                ...newItems(x.id),
                { label: t('新建子主题…'), onClick: () => promptNewTheme(x.id) },
                { divider: true, label: '' },
                { label: t('重命名'), onClick: () => promptRenameTheme(x) },
                { label: t('删除研究主题'), danger: true, onClick: () => promptDeleteTheme(x) },
              ])
            }
            title={t('把卡片网络、整理表、主题库拖到这里归在一起；右键可新建、重命名、删除')}
          >
            <span className="caret"><Icon name={shut ? 'chevronRight' : 'chevronDown'} size={12} /></span>
            <span className="ico"><Icon name={shut ? 'folder' : 'folderOpen'} size={15} /></span>
            <span className="lbl">{x.name}</span>
            <span className="cnt">{n || ''}</span>
            <button className="mini theme-add" title={t('在这个主题里新建')} aria-label={t('在这个主题里新建')} onClick={(e) => (e.stopPropagation(), showMenu(e, [...newItems(x.id), { label: t('新建子主题…'), onClick: () => promptNewTheme(x.id) }]))}><Icon name="plus" size={13} /></button>
          </div>
          {!shut && (
            <>
              {renderThemes(x.kids, depth + 1)}
              {renderItems(x, depth + 1)}
              {!n && !x.kids.length && <div className="side-empty" style={{ paddingLeft: 40 + depth * 14 }}>{t('点 + 新建，或把已有的拖进来')}</div>}
            </>
          )}
        </div>
      );
    });

  // ---------- collections ----------
  const renderCollections = (parentId: string | null, depth: number): JSX.Element[] =>
    collections
      .filter((c) => c.parentId === parentId)
      .sort((a, b) => a.order - b.order)
      .map((c: Collection) => {
        const children = collections.some((x) => x.parentId === c.id);
        const active = view.kind === 'library' && view.filter.kind === 'collection' && view.filter.id === c.id;
        const count = papers.filter((p) => p.collectionIds.includes(c.id)).length;
        return (
          <div key={c.id}>
            <div
              className={'nav-item' + (active ? ' active' : '') + (dropTarget === c.id ? ' drop' : '')}
              style={{ paddingLeft: 12 + depth * 14 }}
              onClick={() => setView({ kind: 'library', filter: { kind: 'collection', id: c.id } })}
              onContextMenu={(e) =>
                showMenu(e, [
                  { label: t('新建子文献集'), onClick: async () => { const n = await askText(t('子文献集名称')); if (n) createCollection(n, c.id); } },
                  { label: t('重命名'), onClick: async () => { const n = await askText(t('重命名文献集'), c.name); if (n) db.collections.update(c.id, { name: n }); } },
                  { label: t('推荐相关论文'), onClick: () => setView({ kind: 'recommend', scope: c.id }) },
                  { divider: true, label: '' },
                  { label: t('删除文献集'), danger: true, onClick: async () => { if (await confirmDialog(t('删除文献集'), t('删除「{name}」及其子文献集？文献本身不会被删除。', { name: c.name }))) deleteCollection(c.id); } },
                ])
              }
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes(DT_PAPERS)) (e.preventDefault(), setDropTarget(c.id));
              }}
              onDragLeave={() => setDropTarget(null)}
              onDrop={(e) => {
                setDropTarget(null);
                const ids = JSON.parse(e.dataTransfer.getData(DT_PAPERS) || '[]');
                if (ids.length) addPapersToCollection(ids, c.id);
              }}
            >
              <span className="caret" onClick={(e) => (e.stopPropagation(), toggle(c.id))}>
                {children ? <Icon name={collapsed[c.id] ? 'chevronRight' : 'chevronDown'} size={12} /> : null}
              </span>
              <span className="ico"><Icon name="folder" size={15} /></span>
              <span className="lbl">{c.name}</span>
              <span className="cnt">{count}</span>
            </div>
            {!collapsed[c.id] && renderCollections(c.id, depth + 1)}
          </div>
        );
      });

  // ---------- topic tree ----------
  const topicNode = (tp: Topic, depth: number) => {
    const active = view.kind === 'topic' && view.topicId === tp.id;
    return (
      <div
        key={tp.id}
        className={'nav-item topic' + (active ? ' active' : '') + (dropTarget === tp.id ? ' drop' : '')}
        style={{ paddingLeft: 28 + depth * 14 }}
        draggable
        onDragStart={(e) => (e.stopPropagation(), e.dataTransfer.setData(DT_ITEM, 'topic:' + tp.id))}
        onClick={() => setView({ kind: 'topic', topicId: tp.id })}
        onContextMenu={(e) =>
          showMenu(e, [
            { label: t('重命名'), onClick: async () => { const n = await askText(t('重命名主题库'), tp.name); if (n) updateTopic(tp.id, { name: n }); } },
            { label: t('归入研究主题'), submenu: themeMenu('topic', tp.id, tp.folderId, themes) },
            { divider: true, label: '' },
            { label: t('删除主题库'), danger: true, onClick: async () => { if (await confirmDialog(t('删除主题库'), t('删除「{name}」及其中的摘录与写作内容？', { name: tp.name }))) { deleteTopic(tp.id); if (active) setView({ kind: 'library', filter: { kind: 'all' } }); } } },
          ])
        }
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes(DT_PAPERS)) (e.preventDefault(), setDropTarget(tp.id));
        }}
        onDragLeave={() => setDropTarget(null)}
        onDrop={(e) => {
          setDropTarget(null);
          const ids = JSON.parse(e.dataTransfer.getData(DT_PAPERS) || '[]');
          if (ids.length) addPapersToTopic(tp.id, ids);
        }}
      >
        <span className="ico"><Icon name="layers" size={15} /></span>
        <span className="lbl">{tp.name}</span>
      </div>
    );
  };

  return (
    <aside className="sidebar">
      <div className="side-section">
        <div className="side-title">{t('我的文献库')}</div>
        {libItem({ kind: 'all' }, t('全部文献'), 'library', papers.length)}
        {libItem({ kind: 'recent' }, t('最近添加'), 'clock')}
        {libItem({ kind: 'favorites' }, t('收藏'), 'star', papers.filter((p) => p.favorite).length)}
        {libItem({ kind: 'unsorted' }, t('未归类'), 'inbox', papers.filter((p) => !p.collectionIds.length).length)}
        <div
          className={'nav-item' + (view.kind === 'recommend' ? ' active' : '')}
          onClick={() => setView({ kind: 'recommend', scope: view.kind === 'library' && view.filter.kind === 'collection' ? view.filter.id : view.kind === 'recommend' ? view.scope : 'all' })}
          title={t('根据文献集推荐相关和最新的论文')}
        >
          <span className="ico"><Icon name="sparkle" size={15} /></span>
          <span className="lbl">{t('推荐文献')}</span>
        </div>
      </div>

      <div className="side-section">
        <div className="side-title">
          {t('文献集')}
          <button className="mini" title={t('新建文献集')} onClick={async () => { const n = await askText(t('新建文献集')); if (n) createCollection(n); }}><Icon name="plus" size={14} /></button>
        </div>
        {renderCollections(null, 0)}
        {!collections.length && <div className="side-empty">{t('点击 + 新建文献集')}</div>}
      </div>

      <div className={'side-section' + (dropTarget === 'th:root' ? ' drop' : '')} {...themeDrop(null)}>
        <div className="side-title fold" data-tour="nets" onClick={() => toggleNet('__themes')} title={t('卡片网络、整理表、主题库可以按研究主题放在一起')}>
          <span className="fold-l">
            <Icon name={netOpen.__themes ? 'chevronRight' : 'chevronDown'} size={12} />
            {t('研究主题')}
          </span>
          <span>
            <button className="mini" title={t('新建研究主题')} aria-label={t('新建研究主题')} onClick={(e) => (e.stopPropagation(), promptNewTheme())}><Icon name="folderPlus" size={14} /></button>
            <button className="mini" title={t('新建')} aria-label={t('新建')} onClick={(e) => (e.stopPropagation(), showMenu(e, [{ label: t('新建研究主题…'), onClick: () => promptNewTheme() }, { divider: true, label: '' }, ...newItems(null)]))}><Icon name="plus" size={14} /></button>
          </span>
        </div>
        {!netOpen.__themes && (
          <>
            {renderThemes(themes, 0)}
            {renderItems(undefined, 0)}
            <div className={'nav-item' + (view.kind === 'questions' && view.dataset ? ' active' : '')} style={{ paddingLeft: 28 }} onClick={() => setView({ kind: 'questions', dataset: true })} title={t('所有卡片的表格')}>
              <span className="ico"><Icon name="table" size={15} /></span>
              <span className="lbl">{t('卡片数据集')}</span>
              <span className="cnt">{allCards.length || ''}</span>
            </div>
          </>
        )}
      </div>

      {tags.length > 0 && (
        <div className="side-section">
          <div className="side-title">{t('标签')}</div>
          <div className="tag-cloud">
            {tags.map((t) => (
              <span
                key={t}
                className={'tag' + (view.kind === 'library' && view.filter.kind === 'tag' && view.filter.tag === t ? ' active' : '')}
                onClick={() => setView({ kind: 'library', filter: { kind: 'tag', tag: t } })}
              >
                #{t}
              </span>
            ))}
          </div>
        </div>
      )}
    </aside>
  );
}
