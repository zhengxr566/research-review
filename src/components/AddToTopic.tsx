import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { db } from '../db';
import { addCategory, createTopic } from '../lib/actions';
import { TagEditor } from './PaperDetails';
import Icon from './Icon';
import { t } from '../i18n';

export interface AddToTopicResult {
  topicId: string;
  categoryId: string | null;
  labels: string[];
  comment: string;
}

/** Panel shown from the reader's selection toolbar: pick topic, category, labels */
export default function AddToTopic({ text, onDone, onCancel }: { text: string; onDone: (r: AddToTopicResult) => void; onCancel: () => void }) {
  const topics = useLiveQuery(() => db.topics.toArray(), []) ?? [];
  const folders = useLiveQuery(() => db.topicFolders.toArray(), []) ?? [];
  const [topicId, setTopicId] = useState<string>(() => localStorage.getItem('rr.lastTopic') ?? '');
  const [categoryId, setCategoryId] = useState<string>('');
  const [labels, setLabels] = useState<string[]>([]);
  const [comment, setComment] = useState('');
  const [newTopic, setNewTopic] = useState('');
  const [newCat, setNewCat] = useState('');
  const [filter, setFilter] = useState('');

  const topic = topics.find((t) => t.id === topicId);
  const path = (fid: string | null): string => {
    const f = folders.find((x) => x.id === fid);
    return f ? path(f.parentId) + f.name + ' / ' : '';
  };
  const existingLabels = useLiveQuery(
    async () => (topicId ? [...new Set((await db.topicItems.where('topicId').equals(topicId).toArray()).flatMap((i) => i.labels))] : []),
    [topicId],
  ) ?? [];
  const list = topics
    .map((t) => ({ t, label: path(t.folderId) + t.name }))
    .filter((x) => x.label.toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => a.label.localeCompare(b.label));

  return (
    <div className="add-topic" onMouseDown={(e) => e.stopPropagation()}>
      <div className="at-quote">“{text.length > 180 ? text.slice(0, 180) + '…' : text}”</div>
      <div className="at-label">{t('选择主题库')}</div>
      {topics.length > 5 && <input className="at-filter" placeholder={t('筛选主题库…')} value={filter} onChange={(e) => setFilter(e.target.value)} />}
      <div className="at-list">
        {list.map(({ t, label }) => (
          <div key={t.id} className={'at-item' + (t.id === topicId ? ' on' : '')} onClick={() => { setTopicId(t.id); setCategoryId(''); }}>
            <Icon name="layers" size={13} /> {label}
          </div>
        ))}
        {!topics.length && <div className="muted small">{t('还没有主题库，在下方新建一个')}</div>}
      </div>
      <div className="row gap">
        <input placeholder={t('新建主题库…')} value={newTopic} onChange={(e) => setNewTopic(e.target.value)} />
        <button
          disabled={!newTopic.trim()}
          onClick={async () => {
            const id = await createTopic(newTopic.trim());
            setTopicId(id);
            setNewTopic('');
          }}
        >
          {t('新建')}
        </button>
      </div>
      {topic && (
        <>
          <div className="at-label">{t('分类')}</div>
          <div className="chips">
            <span className={'cat-chip' + (categoryId === '' ? ' on' : '')} onClick={() => setCategoryId('')}>{t('未分类')}</span>
            {topic.categories.map((c) => (
              <span key={c.id} className={'cat-chip' + (categoryId === c.id ? ' on' : '')} style={{ borderColor: c.color, background: categoryId === c.id ? c.color : undefined }} onClick={() => setCategoryId(c.id)}>
                {c.name}
              </span>
            ))}
          </div>
          <div className="row gap">
            <input placeholder={t('新建分类…')} value={newCat} onChange={(e) => setNewCat(e.target.value)} />
            <button
              disabled={!newCat.trim()}
              onClick={async () => {
                const c = await addCategory(topic.id, newCat.trim());
                if (c) setCategoryId(c.id);
                setNewCat('');
              }}
            >
              {t('添加')}
            </button>
          </div>
          <div className="at-label">{t('标注（主题标签）')}</div>
          <TagEditor tags={labels} onChange={setLabels} placeholder={t('输入标注，回车确认')} />
          {existingLabels.filter((l) => !labels.includes(l)).length > 0 && (
            <div className="chips small">
              {existingLabels
                .filter((l) => !labels.includes(l))
                .map((l) => (
                  <span key={l} className="tag sm click" onClick={() => setLabels([...labels, l])}>+ {l}</span>
                ))}
            </div>
          )}
          <div className="at-label">{t('备注')}</div>
          <textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} placeholder={t('可选')} />
        </>
      )}
      <div className="row gap end">
        <button onClick={onCancel}>{t('取消')}</button>
        <button
          className="primary"
          disabled={!topic}
          onClick={() => {
            localStorage.setItem('rr.lastTopic', topicId);
            onDone({ topicId, categoryId: categoryId || null, labels, comment });
          }}
        >
          {t('加入主题库')}
        </button>
      </div>
    </div>
  );
}
