import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { db, type Collection, type NetFolder, type QuestionNet, type Topic, type TopicFolder } from '../db';
import {
  addPapersToCollection,
  addPapersToTopic,
  createCollection,
  createTopic,
  createTopicFolder,
  deleteCollection,
  deleteTopic,
  deleteTopicFolder,
  updateTopic,
} from '../lib/actions';
import { createNetFolder, deleteNetFolder, ensureNets, moveNetMenu, promptDeleteNet, promptNewNet, promptRenameNet } from '../lib/questions';
import { addToSheet, promptDeleteSheet, promptNewSheet, promptRenameSheet } from '../lib/sheets';
import { createSampleNet } from '../lib/sampleNet';
import { askText, confirmDialog, useMenu, useStore, type LibraryFilter } from '../store';
import Icon from './Icon';
import { t } from '../i18n';

const DT_PAPERS = 'application/x-rr-papers';
const DT_TOPIC = 'application/x-rr-topic';
const DT_TFOLDER = 'application/x-rr-tfolder';
const DT_NET = 'application/x-rr-net';
const DT_NFOLDER = 'application/x-rr-nfolder';

export { DT_PAPERS };

function sameFilter(a: LibraryFilter, b: LibraryFilter) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export default function Sidebar() {
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const showMenu = useMenu((s) => s.show);
  const collections = useLiveQuery(() => db.collections.toArray(), []) ?? [];
  const folders = useLiveQuery(() => db.topicFolders.toArray(), []) ?? [];
  const topics = useLiveQuery(() => db.topics.toArray(), []) ?? [];
  const papers = useLiveQuery(() => db.papers.toArray(), []) ?? [];
  const allCards = useLiveQuery(() => db.cards.toArray(), []) ?? [];
  const cardMap = new Map(allCards.map((c) => [c.id, c]));
  const placedCards = useLiveQuery(() => db.boardCards.toArray(), []) ?? [];
  const nets = (useLiveQuery(() => db.questionNets.toArray(), []) ?? []).sort((a, b) => a.order - b.order);
  const qNet = useStore((s) => s.qNet);
  const netFolders = useLiveQuery(() => db.netFolders.toArray(), []) ?? [];
  const sheets = (useLiveQuery(() => db.sheets.toArray(), []) ?? []).sort((a, b) => a.order - b.order);
  const sheetSizes = useLiveQuery(async () => { const m = new Map<string, number>(); for (const k of (await db.sheetRows.orderBy('sheetId').keys()) as string[]) m.set(k, (m.get(k) ?? 0) + 1); return m; }, []);
  const newSheet = async () => { const id = await promptNewSheet(); if (id) setView({ kind: 'sheet', id }); };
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

  // ---------- card networks, filed in folders ----------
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
                    onDragStart={(e) => (e.stopPropagation(), e.dataTransfer.setData(DT_NET, n.id))}
                    style={{ paddingLeft: 12 + depth * 14 }}
                    onClick={() => (setQNet(n.id), setView({ kind: 'questions' }))}
                    onDoubleClick={() => toggleNet(n.id)}
                    onContextMenu={(e) =>
                      showMenu(e, [
                        { label: t('重命名'), onClick: () => promptRenameNet(n.id, n.name) },
                        { label: t('新建卡片网络…'), onClick: async () => { if (await promptNewNet(n.folderId ?? null)) setView({ kind: 'questions' }); } },
                        { label: t('移到文件夹'), submenu: moveNetMenu(n.id, n.folderId, netFolders) },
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
  const netFolderDrop = (folderId: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (e.dataTransfer.types.includes(DT_NET) || e.dataTransfer.types.includes(DT_NFOLDER)) {
        e.preventDefault();
        e.stopPropagation();
        setDropTarget('nf:' + (folderId ?? 'root'));
      }
    },
    onDragLeave: () => setDropTarget(null),
    onDrop: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(DT_NET) && !e.dataTransfer.types.includes(DT_NFOLDER)) return;
      e.stopPropagation();
      setDropTarget(null);
      const nid = e.dataTransfer.getData(DT_NET);
      if (nid) return void db.questionNets.update(nid, { folderId });
      const fid = e.dataTransfer.getData(DT_NFOLDER);
      if (!fid || fid === folderId) return;
      for (let cur = folderId; cur; cur = netFolders.find((f) => f.id === cur)?.parentId ?? null) if (cur === fid) return; // not into itself
      db.netFolders.update(fid, { parentId: folderId });
    },
  });
  const renderNetFolders = (parentId: string | null, depth: number): JSX.Element[] =>
    netFolders
      .filter((f) => f.parentId === parentId)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((f: NetFolder) => {
        const shut = !!netOpen['nf:' + f.id];
        const inside = nets.filter((n) => n.folderId === f.id);
        return (
          <div key={f.id}>
            <div
              className={'nav-item folder' + (dropTarget === 'nf:' + f.id ? ' drop' : '')}
              style={{ paddingLeft: 12 + depth * 14 }}
              draggable
              onDragStart={(e) => (e.stopPropagation(), e.dataTransfer.setData(DT_NFOLDER, f.id))}
              onClick={() => toggleNet('nf:' + f.id)}
              {...netFolderDrop(f.id)}
              onContextMenu={(e) =>
                showMenu(e, [
                  { label: t('在这里新建卡片网络…'), onClick: async () => { if (await promptNewNet(f.id)) setView({ kind: 'questions' }); } },
                  { label: t('新建子文件夹'), onClick: async () => { const v = await askText(t('文件夹名称')); if (v?.trim()) createNetFolder(v, f.id); } },
                  { label: t('重命名'), onClick: async () => { const v = await askText(t('重命名文件夹'), f.name); if (v?.trim()) db.netFolders.update(f.id, { name: v.trim() }); } },
                  { divider: true, label: '' },
                  { label: t('删除文件夹'), danger: true, onClick: async () => { if (await confirmDialog(t('删除文件夹'), t('删除文件夹「{name}」？其中的卡片网络会移到上一级，不会被删除。', { name: f.name }))) deleteNetFolder(f.id); } },
                ])
              }
              title={t('拖动卡片网络到这里归类；右键可新建、重命名、删除')}
            >
              <span className="caret"><Icon name={shut ? 'chevronRight' : 'chevronDown'} size={12} /></span>
              <span className="ico"><Icon name={shut ? 'folder' : 'folderOpen'} size={15} /></span>
              <span className="lbl">{f.name}</span>
              <span className="cnt">{inside.length || ''}</span>
            </div>
            {!shut && (
              <>
                {renderNetFolders(f.id, depth + 1)}
                {inside.map((n) => renderNet(n, depth + 1))}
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
        style={{ paddingLeft: 26 + depth * 14 }}
        draggable
        onDragStart={(e) => e.dataTransfer.setData(DT_TOPIC, tp.id)}
        onClick={() => setView({ kind: 'topic', topicId: tp.id })}
        onContextMenu={(e) =>
          showMenu(e, [
            { label: t('重命名'), onClick: async () => { const n = await askText(t('重命名主题库'), tp.name); if (n) updateTopic(tp.id, { name: n }); } },
            {
              label: t('移动到文件夹'),
              submenu: [
                { label: t('（根目录）'), onClick: () => updateTopic(tp.id, { folderId: null }) },
                ...folders.map((f) => ({ label: f.name, onClick: () => updateTopic(tp.id, { folderId: f.id }) })),
              ],
            },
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

  const folderDrop = (folderId: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (e.dataTransfer.types.includes(DT_TOPIC) || e.dataTransfer.types.includes(DT_TFOLDER)) {
        e.preventDefault();
        e.stopPropagation();
        setDropTarget('f:' + (folderId ?? 'root'));
      }
    },
    onDragLeave: () => setDropTarget(null),
    onDrop: async (e: React.DragEvent) => {
      e.stopPropagation();
      setDropTarget(null);
      const tid = e.dataTransfer.getData(DT_TOPIC);
      if (tid) return updateTopic(tid, { folderId });
      const fid = e.dataTransfer.getData(DT_TFOLDER);
      if (fid && fid !== folderId) {
        // prevent moving a folder into its own descendant
        let cur = folderId;
        while (cur) {
          if (cur === fid) return;
          cur = folders.find((f) => f.id === cur)?.parentId ?? null;
        }
        db.topicFolders.update(fid, { parentId: folderId });
      }
    },
  });

  const renderFolders = (parentId: string | null, depth: number): JSX.Element[] => [
    ...folders
      .filter((f) => f.parentId === parentId)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((f: TopicFolder) => (
        <div key={f.id}>
          <div
            className={'nav-item folder' + (dropTarget === 'f:' + f.id ? ' drop' : '')}
            style={{ paddingLeft: 12 + depth * 14 }}
            draggable
            onDragStart={(e) => (e.stopPropagation(), e.dataTransfer.setData(DT_TFOLDER, f.id))}
            onClick={() => toggle(f.id)}
            {...folderDrop(f.id)}
            onContextMenu={(e) =>
              showMenu(e, [
                { label: t('新建主题库'), onClick: async () => { const n = await askText(t('主题库名称')); if (n) { const id = await createTopic(n, f.id); setView({ kind: 'topic', topicId: id }); } } },
                { label: t('新建子文件夹'), onClick: async () => { const n = await askText(t('文件夹名称')); if (n) createTopicFolder(n, f.id); } },
                { label: t('重命名'), onClick: async () => { const n = await askText(t('重命名文件夹'), f.name); if (n) db.topicFolders.update(f.id, { name: n }); } },
                { divider: true, label: '' },
                { label: t('删除文件夹'), danger: true, onClick: async () => { if (await confirmDialog(t('删除文件夹'), t('删除文件夹「{name}」？其中的主题库会移到上一级。', { name: f.name }))) deleteTopicFolder(f.id); } },
              ])
            }
          >
            <span className="caret"><Icon name={collapsed[f.id] ? 'chevronRight' : 'chevronDown'} size={12} /></span>
            <span className="ico"><Icon name={collapsed[f.id] ? 'folder' : 'folderOpen'} size={15} /></span>
            <span className="lbl">{f.name}</span>
          </div>
          {!collapsed[f.id] && renderFolders(f.id, depth + 1)}
        </div>
      )),
    ...topics
      .filter((t) => t.folderId === parentId)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((t) => topicNode(t, depth)),
  ];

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

      <div className={'side-section' + (dropTarget === 'nf:root' ? ' drop' : '')} {...netFolderDrop(null)}>
        <div className="side-title fold" data-tour="nets" onClick={() => toggleNet('__section')} title={t('卡片网络')}>
          <span className="fold-l">
            <Icon name={netOpen.__section ? 'chevronRight' : 'chevronDown'} size={12} />
            {t('卡片')}
          </span>
          <span>
            <button className="mini" title={t('新建文件夹')} onClick={async (e) => { e.stopPropagation(); const v = await askText(t('新建文件夹')); if (v?.trim()) createNetFolder(v); }}><Icon name="folderPlus" size={14} /></button>
            <button className="mini" title={t('新建卡片网络')} onClick={async (e) => { e.stopPropagation(); if (await promptNewNet()) setView({ kind: 'questions' }); }}><Icon name="plus" size={14} /></button>
          </span>
        </div>
        {!netOpen.__section && (
          <>
            <div className={'nav-item' + (view.kind === 'questions' && view.dataset ? ' active' : '')} onClick={() => setView({ kind: 'questions', dataset: true })} title={t('所有卡片的表格')}>
              <span className="ico"><Icon name="table" size={15} /></span>
              <span className="lbl">{t('卡片数据集')}</span>
              <span className="cnt">{allCards.length || ''}</span>
            </div>
            {renderNetFolders(null, 0)}
            {nets.filter((n) => !n.folderId || !netFolders.some((f) => f.id === n.folderId)).map((n) => renderNet(n, 0))}
          </>
        )}
      </div>

      <div className="side-section">
        <div className="side-title">
          {t('整理表')}
          <button className="mini" title={t('新建整理表')} onClick={newSheet}><Icon name="plus" size={14} /></button>
        </div>
        {sheets.map((s) => (
          <div
            key={s.id}
            className={'nav-item' + (view.kind === 'sheet' && view.id === s.id ? ' active' : '') + (dropTarget === 'sh:' + s.id ? ' drop' : '')}
            title={t('可以把文献拖到这里')}
            onClick={() => setView({ kind: 'sheet', id: s.id })}
            onContextMenu={(e) =>
              showMenu(e, [
                { label: t('重命名'), onClick: () => promptRenameSheet(s) },
                { label: t('新建整理表'), onClick: newSheet },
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
        ))}
        {!sheets.length && <div className="side-empty">{t('新建一张表，逐篇整理方法、对象、结论，可导出 Excel')}</div>}
      </div>

      <div className={'side-section topics' + (dropTarget === 'f:root' ? ' drop' : '')} {...folderDrop(null)}>
        <div className="side-title">
          {t('主题库')}
          <span>
            <button className="mini" title={t('新建文件夹')} onClick={async () => { const n = await askText(t('新建文件夹')); if (n) createTopicFolder(n); }}><Icon name="folderPlus" size={14} /></button>
            <button className="mini" title={t('新建主题库')} onClick={async () => { const n = await askText(t('新建主题库')); if (n) { const id = await createTopic(n); setView({ kind: 'topic', topicId: id }); } }}><Icon name="plus" size={14} /></button>
          </span>
        </div>
        {renderFolders(null, 0)}
        {!topics.length && !folders.length && <div className="side-empty">{t('新建一个主题库来收集摘录句子和论文')}</div>}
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
