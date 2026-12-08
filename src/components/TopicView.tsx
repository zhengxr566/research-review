import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useRef, useState } from 'react';
import { db, type Category, type Paper, type TopicItem } from '../db';
import { addCategory, deleteTopicItem, moveTopicItem, PALETTE, updateTopic, updateTopicItem } from '../lib/actions';
import { inTextCitation } from '../lib/citation';
import { askText, confirmDialog, useMenu, useStore } from '../store';
import { TagEditor } from './PaperDetails';
import TopicTable from './TopicTable';
import WritingPanel, { type WritingHandle } from './WritingPanel';
import Icon from './Icon';
import { t } from '../i18n';

const DT_ITEM = 'application/x-rr-item';

function ItemCard({
  item,
  paper,
  categories,
  allLabels,
  onDropBefore,
  labelFilter,
}: {
  item: TopicItem;
  paper?: Paper;
  categories: Category[];
  allLabels: string[];
  onDropBefore: (dragId: string) => void;
  labelFilter: (l: string) => void;
}) {
  const openPaper = useStore((s) => s.openPaper);
  const showMenu = useMenu((s) => s.show);
  const [editing, setEditing] = useState(false);
  const [over, setOver] = useState(false);
  const [comment, setComment] = useState(item.comment);
  const cite = paper ? inTextCitation(paper) : t('已删除的文献');
  const dragText = paper
    ? item.type === 'excerpt'
      ? `“${item.text}” [@${paper.citeKey}${item.page ? `, p. ${item.page}` : ''}]`
      : `[@${paper.citeKey}]`
    : item.text;

  return (
    <div
      className={'item-card' + (over ? ' drop-before' : '') + (item.type === 'paper' ? ' paper' : '')}
      draggable={!editing}
      onDragStart={(e) => {
        e.dataTransfer.setData(DT_ITEM, item.id);
        e.dataTransfer.setData('text/plain', dragText);
        e.dataTransfer.effectAllowed = 'copyMove';
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(DT_ITEM)) (e.preventDefault(), e.stopPropagation(), setOver(true));
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.stopPropagation();
        setOver(false);
        const id = e.dataTransfer.getData(DT_ITEM);
        if (id && id !== item.id) onDropBefore(id);
      }}
      onContextMenu={(e) =>
        showMenu(e, [
          { label: t('编辑标注 / 备注'), onClick: () => setEditing(true) },
          {
            label: t('移动到分类'),
            submenu: [
              { label: t('未分类'), onClick: () => moveTopicItem(item.id, null, null) },
              ...categories.map((c) => ({ label: c.name, onClick: () => moveTopicItem(item.id, c.id, null) })),
            ],
          },
          { label: t('复制（带引用）'), onClick: () => navigator.clipboard.writeText(dragText) },
          ...(paper?.hasFile ? [{ label: t('在阅读器中打开'), onClick: () => openPaper(paper.id, item.page ?? 1, item.annotationId) }] : []),
          { divider: true, label: '' },
          { label: t('从主题库移除'), danger: true, onClick: async () => { if (await confirmDialog(t('移除'), t('从主题库移除这条内容？（PDF 中的高亮会保留）'), t('移除'))) deleteTopicItem(item.id); } },
        ])
      }
    >
      <div className="ic-handle" title={t('拖动排序，或拖到右侧写作区')}><Icon name="grip" size={14} /></div>
      <div className="ic-body">
        {item.type === 'excerpt' ? (
          <div className="ic-text">“{item.text}”</div>
        ) : (
          <div className="ic-text paper-title"><Icon name="fileText" size={14} /> {paper?.title}</div>
        )}
        <div className="ic-meta">
          <span
            className="ic-src"
            title={paper?.title}
            onClick={() => paper?.hasFile && openPaper(paper.id, item.page ?? 1, item.annotationId)}
          >
            ({cite}{item.page ? `, p.${item.page}` : ''})
          </span>
          {!editing && item.labels.map((l) => (
            <span key={l} className="tag sm click" onClick={() => labelFilter(l)} title={t('按此标注筛选')}>{l}</span>
          ))}
          {!editing && (
            <button className="link-btn" onClick={() => setEditing(true)}>{item.labels.length || item.comment ? t('编辑') : t('+ 标注')}</button>
          )}
        </div>
        {!editing && item.comment && <div className="ic-comment">{item.comment}</div>}
        {editing && (
          <div className="ic-edit" onMouseDown={(e) => e.stopPropagation()}>
            <TagEditor tags={item.labels} onChange={(labels) => updateTopicItem(item.id, { labels })} placeholder={t('标注主题，回车确认')} />
            {allLabels.filter((l) => !item.labels.includes(l)).length > 0 && (
              <div className="chips small">
                {allLabels.filter((l) => !item.labels.includes(l)).slice(0, 20).map((l) => (
                  <span key={l} className="tag sm click" onClick={() => updateTopicItem(item.id, { labels: [...item.labels, l] })}>+ {l}</span>
                ))}
              </div>
            )}
            <textarea rows={2} value={comment} placeholder={t('备注 / 你的理解')} onChange={(e) => setComment(e.target.value)} />
            <div className="row gap end">
              <button className="primary" onClick={() => (updateTopicItem(item.id, { comment }), setEditing(false))}>{t('完成')}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function TopicView({ topicId }: { topicId: string }) {
  const topic = useLiveQuery(() => db.topics.get(topicId), [topicId]);
  const items = useLiveQuery(() => db.topicItems.where('topicId').equals(topicId).toArray(), [topicId]) ?? [];
  const papers = useLiveQuery(() => db.papers.toArray(), []) ?? [];
  const folders = useLiveQuery(() => db.topicFolders.toArray(), []) ?? [];
  const showMenu = useMenu((s) => s.show);
  const [labelFilter, setLabelFilter] = useState<string | null>(null);
  const [paperFilter, setPaperFilter] = useState<string>('');
  const [q, setQ] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [dropCat, setDropCat] = useState<string | null>(null);
  const [rightW, setRightW] = useState(() => Number(localStorage.getItem('rr.rightW')) || 440);
  const writingRef = useRef<WritingHandle>(null);

  const paperMap = useMemo(() => new Map(papers.map((p) => [p.id, p])), [papers]);
  const sortedItems = useMemo(() => [...items].sort((a, b) => a.order - b.order), [items]);
  const allLabels = useMemo(() => [...new Set(items.flatMap((i) => i.labels))].sort(), [items]);
  const topicPapers = useMemo(() => [...new Set(items.map((i) => i.paperId))].map((id) => paperMap.get(id)).filter(Boolean) as Paper[], [items, paperMap]);

  if (!topic) return <div className="empty-big"><p>{t('主题库不存在')}</p></div>;

  const visible = sortedItems.filter(
    (i) =>
      (!labelFilter || i.labels.includes(labelFilter)) &&
      (!paperFilter || i.paperId === paperFilter) &&
      (!q || (i.text + ' ' + i.comment + ' ' + i.labels.join(' ') + ' ' + (paperMap.get(i.paperId)?.title ?? '')).toLowerCase().includes(q.toLowerCase())),
  );

  const folderPath = (fid: string | null): string => {
    const f = folders.find((x) => x.id === fid);
    return f ? folderPath(f.parentId) + f.name + ' / ' : '';
  };

  const sections: { cat: Category | null; key: string }[] = [...topic.categories.map((c) => ({ cat: c, key: c.id })), { cat: null, key: '__none' }];

  const catMenu = (e: React.MouseEvent, c: Category, idx: number) =>
    showMenu(e, [
      { label: t('重命名分类'), onClick: async () => { const n = await askText(t('重命名分类'), c.name); if (n) updateTopic(topic.id, { categories: topic.categories.map((x) => (x.id === c.id ? { ...x, name: n } : x)) }); } },
      {
        label: t('更换颜色'),
        submenu: PALETTE.map((col) => ({ label: '■ ' + col, onClick: () => updateTopic(topic.id, { categories: topic.categories.map((x) => (x.id === c.id ? { ...x, color: col } : x)) }) })),
      },
      { label: t('上移'), disabled: idx === 0, onClick: () => { const cs = [...topic.categories]; [cs[idx - 1], cs[idx]] = [cs[idx], cs[idx - 1]]; updateTopic(topic.id, { categories: cs }); } },
      { label: t('下移'), disabled: idx === topic.categories.length - 1, onClick: () => { const cs = [...topic.categories]; [cs[idx + 1], cs[idx]] = [cs[idx], cs[idx + 1]]; updateTopic(topic.id, { categories: cs }); } },
      { divider: true, label: '' },
      {
        label: t('删除分类'),
        danger: true,
        onClick: async () => {
          if (!(await confirmDialog(t('删除分类'), t('删除分类「{name}」？其中的内容会移到「未分类」。', { name: c.name })))) return;
          await db.topicItems.where('topicId').equals(topic.id).modify((i) => { if (i.categoryId === c.id) i.categoryId = null; });
          updateTopic(topic.id, { categories: topic.categories.filter((x) => x.id !== c.id) });
        },
      },
    ]);

  const startResize = (e: React.MouseEvent) => {
    const startX = e.clientX;
    const startW = rightW;
    const move = (ev: MouseEvent) => setRightW(Math.min(900, Math.max(280, startW - (ev.clientX - startX))));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      setRightW((w) => (localStorage.setItem('rr.rightW', String(w)), w));
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  return (
    <div className="topic-view">
      <div className="topic-left">
        <div className="topic-header">
          <div className="crumb muted small">{t('主题库')} / {folderPath(topic.folderId)}</div>
          <h2 onDoubleClick={async () => { const n = await askText(t('重命名主题库'), topic.name); if (n) updateTopic(topic.id, { name: n }); }} title={t('双击重命名')}>
            {topic.name}
          </h2>
          <input
            className="desc"
            placeholder={t('添加主题库描述 / 研究问题…')}
            defaultValue={topic.description}
            key={topic.id}
            onBlur={(e) => e.target.value !== topic.description && updateTopic(topic.id, { description: e.target.value })}
          />
          <div className="stats muted small">
            {t('{a} 条摘录 · {b} 篇整篇文献 · 涉及 {c} 篇论文 · {d} 个分类 · {e} 个标注', { a: items.filter((i) => i.type === 'excerpt').length, b: items.filter((i) => i.type === 'paper').length, c: topicPapers.length, d: topic.categories.length, e: allLabels.length })}
          </div>
          <div className="filters">
            <button className="primary" onClick={async () => { const n = await askText(t('新建分类')); if (n) addCategory(topic.id, n); }}><Icon name="plus" size={14} /> {t('分类')}</button>
            <input className="search" placeholder={t('搜索摘录…')} value={q} onChange={(e) => setQ(e.target.value)} />
            <select value={paperFilter} onChange={(e) => setPaperFilter(e.target.value)}>
              <option value="">{t('全部文献')}</option>
              {topicPapers.map((p) => <option key={p.id} value={p.id}>{inTextCitation(p)} — {p.title.slice(0, 40)}</option>)}
            </select>
            <select value={labelFilter ?? ''} onChange={(e) => setLabelFilter(e.target.value || null)}>
              <option value="">{t('全部标注')}</option>
              {allLabels.map((l) => <option key={l} value={l}>{l}</option>)}
            </select>
            {(labelFilter || paperFilter || q) && <button onClick={() => (setLabelFilter(null), setPaperFilter(''), setQ(''))}>{t('清除筛选')}</button>}
          </div>
        </div>

        <div className="topic-scroll">
          <div className="board">
            {sections.map(({ cat, key }, idx) => {
              const its = visible.filter((i) => (cat ? i.categoryId === cat.id : !i.categoryId || !topic.categories.some((c) => c.id === i.categoryId)));
              if (!cat && !its.length && topic.categories.length) return null;
              return (
                <div
                  key={key}
                  className={'cat-section' + (dropCat === key ? ' drop' : '')}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes(DT_ITEM)) (e.preventDefault(), setDropCat(key));
                  }}
                  onDragLeave={() => setDropCat(null)}
                  onDrop={(e) => {
                    setDropCat(null);
                    const id = e.dataTransfer.getData(DT_ITEM);
                    if (id) moveTopicItem(id, cat?.id ?? null, null);
                  }}
                >
                  <div className="cat-head" onContextMenu={(e) => cat && catMenu(e, cat, idx)}>
                    <span className="caret" onClick={() => setCollapsed((c) => ({ ...c, [key]: !c[key] }))}><Icon name={collapsed[key] ? 'chevronRight' : 'chevronDown'} size={13} /></span>
                    <span className="cat-dot" style={{ background: cat?.color ?? '#d4d4d8' }} />
                    <b>{cat?.name ?? t('未分类')}</b>
                    <span className="cnt">{its.length}</span>
                    <div className="spacer" />
                    {cat && <button className="mini" onClick={(e) => catMenu(e, cat, idx)}><Icon name="more" size={15} /></button>}
                  </div>
                  {!collapsed[key] && (
                    <div className="cat-items">
                      {its.map((it) => (
                        <ItemCard
                          key={it.id}
                          item={it}
                          paper={paperMap.get(it.paperId)}
                          categories={topic.categories}
                          allLabels={allLabels}
                          onDropBefore={(dragId) => moveTopicItem(dragId, cat?.id ?? null, it.id)}
                          labelFilter={setLabelFilter}
                        />
                      ))}
                      {!its.length && <div className="cat-empty">{t('把摘录拖到这里')}</div>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <TopicTable topic={topic} items={items} paperMap={paperMap} onInsert={(md) => writingRef.current?.insert(md)} />
        </div>
      </div>
      <div className="resizer" onMouseDown={startResize} />
      <div className="topic-right" style={{ width: rightW }}>
        <WritingPanel ref={writingRef} topic={topic} items={items} paperMap={paperMap} />
      </div>
    </div>
  );
}
