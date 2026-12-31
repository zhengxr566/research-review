import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef, useState } from 'react';
import { db, type Paper } from '../db';
import { attachPdf, downloadPdfs, updatePaper } from '../lib/actions';
import { apaReference, inTextCitation, paperType, PAPER_TYPES, toBibTeX, typeLabel, venueLabel } from '../lib/citation';
import { normalizeDoi, resolveMetadata } from '../lib/crossref';
import { useStore } from '../store';
import PanelResizer from './PanelResizer';
import PaperCards from './PaperCards';
import { cleanUrl, sourceIdFor } from '../lib/cards';
import Icon from './Icon';
import { t } from '../i18n';

/** open a web link in the system browser (the desktop app routes window.open to the default browser) */
function openLink(url: string) {
  let u = url.trim();
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u.replace(/^\/+/, '');
  window.open(u, '_blank', 'noopener');
}
const doiUrl = (doi: string) => 'https://doi.org/' + doi.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '');

function Field({
  label,
  value,
  onSave,
  multiline,
  placeholder,
  title,
}: {
  label: string;
  value: string;
  onSave: (v: string) => void;
  multiline?: boolean;
  placeholder?: string;
  title?: string;
}) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => v !== value && onSave(v);
  return (
    <label className="field" title={title}>
      <span>{label}</span>
      {multiline ? (
        <textarea value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={commit} rows={4} />
      ) : (
        <input value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
      )}
    </label>
  );
}

/** One web address row: saved on blur or Enter; the empty row at the end adds a new address */
function UrlRow({ value, first, onSave, onRemove }: { value: string; first: boolean; onSave: (v: string) => void; onRemove?: () => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => {
    if (v === value) return;
    const c = cleanUrl(v);
    if (!value) setV(''); // the new-address row empties again; the address moves into a row of its own
    onSave(c);
  };
  return (
    <div className="doi-row url-row">
      <label className="field">
        {first && <span>URL</span>}
        <input value={v} placeholder={value ? '' : first ? 'https://…' : t('再添加一个网址…')} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
      </label>
      <button disabled={!value} onClick={() => openLink(value)} title={t('在浏览器中打开')}><Icon name="external" size={13} /> {t('打开')}</button>
      {onRemove ? <button className="icon-only" onClick={onRemove} title={t('删除这个网址')}><Icon name="x" size={13} /></button> : <span className="url-gap" />}
    </div>
  );
}

function UrlList({ paper, save }: { paper: Paper; save: (c: Partial<Paper>) => void }) {
  const all = [paper.url ?? '', ...(paper.urls ?? [])].map((u) => u.trim()).filter(Boolean);
  const store = (next: string[]) => {
    const list = next.map((u) => u.trim()).filter(Boolean).filter((u, i, a) => a.indexOf(u) === i);
    save({ url: list[0] ?? '', urls: list.slice(1) });
  };
  return (
    <div className="url-list">
      {all.map((u, i) => (
        <UrlRow key={i + u} value={u} first={i === 0} onSave={(v) => store(all.map((x, j) => (j === i ? v : x)))} onRemove={() => store(all.filter((_, j) => j !== i))} />
      ))}
      <UrlRow key={'new' + all.length} value="" first={!all.length} onSave={(v) => v && store([...all, v])} />
    </div>
  );
}

export function TagEditor({ tags, onChange, placeholder = t('添加标签，回车确认') }: { tags: string[]; onChange: (t: string[]) => void; placeholder?: string }) {
  const [v, setV] = useState('');
  const commit = () => {
    const nt = v.trim().replace(/^#/, '');
    if (nt && !tags.includes(nt)) onChange([...tags, nt]);
    setV('');
  };
  return (
    <div className="tag-editor">
      {tags.map((t) => (
        <span key={t} className="tag">
          {t}
          <b onClick={() => onChange(tags.filter((x) => x !== t))}><Icon name="x" size={11} /></b>
        </span>
      ))}
      <input
        value={v}
        placeholder={placeholder}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return; // IME (中文输入法) composing
          if ((e.key === 'Enter' || e.key === ',' || e.key === '，' || e.key === '、') && v.trim()) {
            e.preventDefault();
            commit();
          } else if (e.key === 'Backspace' && !v && tags.length) onChange(tags.slice(0, -1));
        }}
        onBlur={commit}
      />
    </div>
  );
}

/**
 * A paper's bibliographic fields (type, title, authors, year, venue, DOI, web addresses), saved to the paper
 * itself: shown in the library's details and on the paper's source card, which share the same record.
 */
export function PaperBibFields({ paper }: { paper: Paper }) {
  const [keySaves, setKeySaves] = useState(0); // shows the key as it was saved, also when it came out as before
  const setStatus = useStore((s) => s.setStatus);
  const save = (changes: Partial<Paper>) => updatePaper(paper.id, changes);
  const fetchDoi = async () => {
    setStatus(paper.doi ? t('正在通过 DOI 获取元数据…') : t('正在联网查找文献信息…'));
    try {
      const cr = await resolveMetadata(paper);
      if (cr) await save(cr);
      setStatus(cr ? t('已更新元数据') : paper.doi ? t('未找到该 DOI') : t('没有在 CrossRef 找到匹配的文献'));
    } catch {
      setStatus(t('网络错误，无法获取'));
    }
    setTimeout(() => setStatus(''), 3000);
  };
  return (
    <>
      <label className="field">
        <span>{t('类型')}</span>
        <select value={paperType(paper)} onChange={(e) => save({ type: e.target.value })}>
          {PAPER_TYPES.map((k) => <option key={k} value={k}>{typeLabel(k)}</option>)}
        </select>
      </label>
      <Field label={t('标题')} value={paper.title} onSave={(v) => save({ title: v })} multiline />
      <Field
        label={t('作者（; 分隔）')}
        value={paper.authors.join('; ')}
        onSave={(v) => save({ authors: v.split(';').map((s) => s.trim()).filter(Boolean) })}
      />
      <div className="grid2">
        <Field label={t('年份')} value={paper.year?.toString() ?? ''} onSave={(v) => save({ year: parseInt(v) || undefined })} />
        <Field
          key={paper.id + keySaves}
          label={t('引用键')}
          value={paper.citeKey}
          title={paper.keyOwn ? t('自己写的引用键，不会自动改变；清空后恢复为自动') : t('随作者和年份自动更新，Memo 和论文里的引用一起更新；自己改过之后就不再自动改变')}
          onSave={(v) => void save({ citeKey: v }).then(() => setKeySaves((n) => n + 1))}
        />
      </div>
      <Field label={venueLabel(paperType(paper))} value={paper.journal ?? ''} onSave={(v) => save({ journal: v })} />
      {['article', 'inproceedings', 'misc'].includes(paperType(paper)) ? (
        <div className="grid3">
          <Field label={t('卷')} value={paper.volume ?? ''} onSave={(v) => save({ volume: v })} />
          <Field label={t('期')} value={paper.issue ?? ''} onSave={(v) => save({ issue: v })} />
          <Field label={t('页码')} value={paper.pages ?? ''} onSave={(v) => save({ pages: v })} />
        </div>
      ) : paperType(paper) === 'incollection' ? (
        <Field label={t('页码')} value={paper.pages ?? ''} onSave={(v) => save({ pages: v })} />
      ) : null}
      <div className="doi-row">
        <Field label="DOI" value={paper.doi ?? ''} onSave={(v) => save({ doi: normalizeDoi(v) })} />
        <button onClick={fetchDoi} title={t('根据 DOI（没有时按标题）从 CrossRef 更新年份、期刊等信息')}><Icon name="refresh" size={13} /> {t('获取')}</button>
        <button className="icon-only" disabled={!paper.doi?.trim()} onClick={() => openLink(doiUrl(paper.doi!))} title={t('在浏览器中打开 DOI 链接')}><Icon name="external" size={14} /></button>
      </div>
      <UrlList paper={paper} save={save} />
    </>
  );
}

export default function PaperDetails({ paper, multi = 0, inReader = false, onHide }: { paper?: Paper; multi?: number; inReader?: boolean; onHide?: () => void }) {
  const openPaper = useStore((s) => s.openPaper);
  const setStatus = useStore((s) => s.setStatus);
  const collections = useLiveQuery(() => db.collections.toArray(), []) ?? [];
  const topicItems = useLiveQuery(() => (paper ? db.topicItems.where('paperId').equals(paper.id).toArray() : []), [paper?.id]) ?? [];
  const topics = useLiveQuery(() => db.topics.toArray(), []) ?? [];
  const [tab, setTab] = useState<'info' | 'notes' | 'questions'>('info');
  const qCount = useLiveQuery(() => (paper ? db.cardLinks.where('from').equals(sourceIdFor(paper.id)).count() : 0), [paper?.id]) ?? 0;
  const attachInput = useRef<HTMLInputElement>(null);

  if (!paper)
    return (
      <aside className="details">
        <PanelResizer storageKey="rr.w.details" edge="left" min={220} max={720} />
        {onHide && <button className="mini details-hide" title={t('收起右侧面板')} onClick={onHide}>✕</button>}
        <div className="details-empty">{multi ? t('已选择 {n} 篇文献', { n: multi }) : t('选择一篇文献查看详情')}</div>
      </aside>
    );

  const save = (changes: Partial<Paper>) => updatePaper(paper.id, changes);
  const topicNames = [...new Set(topicItems.map((i) => topics.find((t) => t.id === i.topicId)?.name).filter(Boolean))];

  return (
    <aside className={'details' + (inReader ? ' in-reader' : '')}>
      {!inReader && <PanelResizer storageKey="rr.w.details" edge="left" min={220} max={720} />}
      {onHide && <button className="mini details-hide" title={t('收起右侧面板')} onClick={onHide}>✕</button>}
      <div className="seg">
        <button className={tab === 'info' ? 'on' : ''} onClick={() => setTab('info')}>{t('详情')}</button>
        <button className={tab === 'notes' ? 'on' : ''} onClick={() => setTab('notes')}>{t('笔记')}</button>
        {!inReader && <button className={tab === 'questions' ? 'on' : ''} onClick={() => setTab('questions')}>{t('卡片')} {qCount || ''}</button>}
      </div>
      {tab === 'questions' && !inReader ? (
        <div className="details-body pq-scroll"><PaperCards paperId={paper.id} /></div>
      ) : tab === 'info' ? (
        <div className="details-body">
          {!inReader && (
            <div className="row gap">
              {paper.hasFile ? (
                <>
                  <button className="primary" onClick={() => openPaper(paper.id)}>{t('阅读 PDF')}</button>
                  <button className="icon-only" onClick={() => downloadPdfs([paper])} title={t('下载 PDF')}><Icon name="download" size={14} /></button>
                </>
              ) : (
                <button onClick={() => attachInput.current?.click()}>{t('附加 PDF…')}</button>
              )}
              <button onClick={() => navigator.clipboard.writeText(apaReference(paper))} title={t('复制 APA 参考文献')}>{t('复制引用')}</button>
              <button onClick={() => navigator.clipboard.writeText(toBibTeX(paper))}>{t('复制 BibTeX')}</button>
              <input ref={attachInput} type="file" accept=".pdf" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) attachPdf(paper.id, f); e.target.value = ''; }} />
            </div>
          )}
          <PaperBibFields paper={paper} />
          <Field label={t('摘要')} value={paper.abstract ?? ''} onSave={(v) => save({ abstract: v })} multiline />
          <label className="field">
            <span>{t('标签')}</span>
            <TagEditor tags={paper.tags} onChange={(tags) => save({ tags })} />
          </label>
          <label className="field">
            <span>{t('关键词')}</span>
            <TagEditor tags={paper.keywords} onChange={(keywords) => save({ keywords })} placeholder={t('添加关键词')} />
          </label>
          <div className="field">
            <span>{t('文献集')}</span>
            <div className="chips">
              {collections.map((c) => (
                <label key={c.id} className="chk">
                  <input
                    type="checkbox"
                    checked={paper.collectionIds.includes(c.id)}
                    onChange={(e) =>
                      save({ collectionIds: e.target.checked ? [...paper.collectionIds, c.id] : paper.collectionIds.filter((x) => x !== c.id) })
                    }
                  />
                  {c.name}
                </label>
              ))}
              {!collections.length && <em className="muted">{t('暂无文献集')}</em>}
            </div>
            {collections.length > 0 && <div className="muted small">{t('可同时勾选多个：PDF 只存一份，批注和摘录在各个文献集里都一样。')}</div>}
          </div>
          {topicNames.length > 0 && (
            <div className="field">
              <span>{t('已收录于主题库')}</span>
              <div className="chips">{topicNames.map((n) => <span key={n} className="tag">{n}</span>)}</div>
            </div>
          )}
          <div className="field">
            <span>{t('引用格式')}</span>
            <div className="cite-preview">({inTextCitation(paper)})<br />{apaReference(paper)}</div>
          </div>
          {paper.fileName && <div className="muted small">{t('文件：')}{paper.fileName}</div>}
        </div>
      ) : (
        <div className="details-body notes">
          <Field label={t('对这篇文献的笔记')} value={paper.notes ?? ''} onSave={(v) => save({ notes: v })} multiline placeholder={t('写下你的阅读笔记…')} />
        </div>
      )}
    </aside>
  );
}
