import { useLiveQuery } from 'dexie-react-hooks';
import { marked } from 'marked';
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { db, type Paper, type Topic, type TopicItem } from '../db';
import { createTopicDoc, deleteTopicDoc, downloadBlob, updateTopicDoc } from '../lib/actions';
import { apaReference, inTextCitation, lastName } from '../lib/citation';
import { askText, confirmDialog, useMenu } from '../store';
import Icon from './Icon';
import { t } from '../i18n';

export interface WritingHandle {
  insert: (text: string) => void;
}

const CITE_RE = /\[((?:@[^\]\s;,]+(?:,\s*[^\];]*)?;?\s*)+)\]/g;

/** Replace [@key] / [@a; @b, p. 3] with author-year citations and build a reference list */
export function renderWithCitations(md: string, papersByKey: Map<string, Paper>) {
  const cited = new Map<string, Paper>();
  const body = md.replace(CITE_RE, (whole, inner: string) => {
    const parts = inner.split(';').map((s) => s.trim()).filter(Boolean);
    const out: string[] = [];
    for (const part of parts) {
      const m = part.match(/^@([^\s,]+)(?:,\s*(.*))?$/);
      if (!m) return whole;
      const p = papersByKey.get(m[1]);
      if (!p) {
        out.push(`<span class="cite-missing">${m[1]}?</span>`);
        continue;
      }
      cited.set(p.citeKey, p);
      out.push(inTextCitation(p) + (m[2] ? `, ${m[2]}` : ''));
    }
    return `(${out.join('; ')})`;
  });
  const refs = [...cited.values()].sort((a, b) => lastName(a.authors[0] ?? a.title).localeCompare(lastName(b.authors[0] ?? b.title)));
  return { body, refs };
}

const WritingPanel = forwardRef<WritingHandle, { topic: Topic; items: TopicItem[]; paperMap: Map<string, Paper> }>(function WritingPanel(
  { topic, items, paperMap },
  ref,
) {
  const docs = useLiveQuery(() => db.topicDocs.where('topicId').equals(topic.id).toArray(), [topic.id]) ?? [];
  const allPapers = useLiveQuery(() => db.papers.toArray(), []) ?? [];
  const showMenu = useMenu((s) => s.show);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [preview, setPreview] = useState(false);
  const [citePicker, setCitePicker] = useState(false);
  const [citeQuery, setCiteQuery] = useState('');
  const taRef = useRef<HTMLTextAreaElement>(null);
  const saveTimer = useRef<number>();
  const pending = useRef<{ id: string; v: string } | null>(null);
  const flush = () => {
    window.clearTimeout(saveTimer.current);
    if (pending.current) updateTopicDoc(pending.current.id, { content: pending.current.v });
    pending.current = null;
  };
  const sorted = [...docs].sort((a, b) => a.order - b.order);
  const active = sorted.find((d) => d.id === activeId) ?? sorted[0];

  useEffect(() => {
    flush();
    setText(active?.content ?? '');
    // only when switching documents
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id]);

  // changed from outside (a citation key was renamed, or another device wrote)
  useEffect(() => {
    if (active && !pending.current) setText(active.content);
  }, [active?.content]); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (v: string) => {
    setText(v);
    if (!active) return;
    if (pending.current && pending.current.id !== active.id) flush();
    pending.current = { id: active.id, v };
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(flush, 400);
  };
  // flush pending save on unmount
  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const insertAtCursor = (s: string) => {
    const ta = taRef.current;
    if (!ta || preview) {
      change(text + (text.endsWith('\n') || !text ? '' : '\n\n') + s);
      return;
    }
    const a = ta.selectionStart;
    const b = ta.selectionEnd;
    const nv = text.slice(0, a) + s + text.slice(b);
    change(nv);
    requestAnimationFrame(() => {
      ta.focus();
      ta.selectionStart = ta.selectionEnd = a + s.length;
    });
  };
  useImperativeHandle(ref, () => ({ insert: (s: string) => insertAtCursor('\n' + s + '\n') }));

  const papersByKey = useMemo(() => new Map(allPapers.map((p) => [p.citeKey, p])), [allPapers]);
  const topicPaperIds = new Set(items.map((i) => i.paperId));
  const pickList = allPapers
    .filter((p) => {
      const q = citeQuery.toLowerCase();
      return !q || (p.title + p.authors.join(' ') + p.year + p.citeKey).toLowerCase().includes(q);
    })
    .sort((a, b) => Number(topicPaperIds.has(b.id)) - Number(topicPaperIds.has(a.id)) || a.citeKey.localeCompare(b.citeKey));

  const generateOutline = async () => {
    const cats: { id: string | null; name: string }[] = [...topic.categories.map((c) => ({ id: c.id as string | null, name: c.name })), { id: null, name: t('未分类') }];
    const lines: string[] = [`# ${topic.name}`, ''];
    if (topic.description) lines.push(topic.description, '');
    for (const c of cats) {
      const its = items.filter((i) => i.categoryId === c.id).sort((a, b) => a.order - b.order);
      if (!its.length) continue;
      lines.push(`## ${c.name}`, '');
      const labels = [...new Set(its.flatMap((i) => (i.labels.length ? i.labels : [''])))];
      for (const l of labels) {
        const group = its.filter((i) => (l ? i.labels.includes(l) : !i.labels.length));
        if (l) lines.push(`### ${l}`, '');
        for (const i of group) {
          const p = paperMap.get(i.paperId);
          if (!p) continue;
          const loc = i.page ? `, p. ${i.page}` : '';
          if (i.type === 'excerpt') lines.push(`- “${i.text}” [@${p.citeKey}${loc}]${i.comment ? ` —— ${i.comment}` : ''}`);
          else lines.push(`- ${p.title} [@${p.citeKey}]${i.comment ? ` —— ${i.comment}` : ''}`);
        }
        lines.push('');
      }
    }
    const id = await createTopicDoc(topic.id, 'draft', `${t('大纲草稿')} ${new Date().toLocaleDateString()}`, lines.join('\n'));
    setActiveId(id);
    setPreview(false);
  };

  const rendered = useMemo(() => {
    if (!preview) return '';
    const { body, refs } = renderWithCitations(text, papersByKey);
    let html = marked.parse(body, { async: false }) as string;
    if (refs.length) html += `<h2>{t('参考文献')}</h2><ol class="refs">${refs.map((p) => `<li>${apaReference(p).replace(/</g, '&lt;')}</li>`).join('')}</ol>`;
    return html;
  }, [preview, text, papersByKey]);

  const exportDoc = (withRefs: boolean) => {
    if (!active) return;
    let out = text;
    if (withRefs) {
      const { body, refs } = renderWithCitations(text, papersByKey);
      out = body.replace(/<span class="cite-missing">(.*?)<\/span>/g, '$1') + (refs.length ? t('\n\n## 参考文献\n\n') + refs.map((p) => '- ' + apaReference(p)).join('\n') : '');
    }
    downloadBlob(new Blob([out], { type: 'text/markdown' }), `${active.title}.md`);
  };

  const words = text.replace(/\s+/g, '').length;

  return (
    <div className="writing">
      <div className="doc-tabs">
        {sorted.map((d) => (
          <div
            key={d.id}
            className={'doc-tab' + (d.id === active?.id ? ' on' : '')}
            onClick={() => setActiveId(d.id)}
            onContextMenu={(e) =>
              showMenu(e, [
                { label: t('重命名'), onClick: async () => { const n = await askText(t('重命名文档'), d.title); if (n) updateTopicDoc(d.id, { title: n }); } },
                { label: d.kind === 'memo' ? t('设为写作稿') : t('设为 Memo'), onClick: () => updateTopicDoc(d.id, { kind: d.kind === 'memo' ? 'draft' : 'memo' }) },
                { divider: true, label: '' },
                { label: t('删除文档'), danger: true, onClick: async () => { if (await confirmDialog(t('删除文档'), t('删除「{name}」？此操作无法撤销。', { name: d.title }))) deleteTopicDoc(d.id); } },
              ])
            }
            title={t('右键：重命名 / 删除')}
          >
            <Icon name={d.kind === 'memo' ? 'memo' : 'pen'} size={13} /> {d.title}
          </div>
        ))}
        <button
          className="mini"
          title={t('新建文档')}
          onClick={(e) =>
            showMenu(e, [
              { label: t('新建 Memo 总结'), onClick: async () => { const n = await askText(t('Memo 名称'), 'Memo'); if (n) setActiveId(await createTopicDoc(topic.id, 'memo', n)); } },
              { label: t('新建论文写作稿'), onClick: async () => { const n = await askText(t('写作稿名称'), t('论文草稿')); if (n) setActiveId(await createTopicDoc(topic.id, 'draft', n)); } },
            ])
          }
        >
          <Icon name="plus" size={14} />
        </button>
      </div>
      <div className="w-toolbar">
        <button className={!preview ? 'on' : ''} onClick={() => setPreview(false)}>{t('编辑')}</button>
        <button className={preview ? 'on' : ''} onClick={() => setPreview(true)}>{t('预览')}</button>
        <div className="sep" />
        <button onClick={() => setCitePicker(!citePicker)} disabled={preview || !active}>{t('插入引用')}</button>
        <button onClick={generateOutline} title={t('按分类和标注把摘录整理成写作大纲（新建文档）')}>{t('由分类生成大纲')}</button>
        <div className="spacer" />
        <button onClick={(e) => showMenu(e, [
          { label: t('导出 Markdown（保留 [@引用键]）'), onClick: () => exportDoc(false) },
          { label: t('导出 Markdown（格式化引用 + 参考文献）'), onClick: () => exportDoc(true) },
          { label: t('复制全文'), onClick: () => navigator.clipboard.writeText(text) },
        ])}>{t('导出')} <Icon name="chevronDown" size={12} /></button>
      </div>
      {citePicker && !preview && (
        <div className="cite-picker">
          <input autoFocus placeholder={t('搜索文献（本主题库的文献优先）…')} value={citeQuery} onChange={(e) => setCiteQuery(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setCitePicker(false)} />
          <div className="cp-list">
            {pickList.slice(0, 50).map((p) => (
              <div
                key={p.id}
                className="cp-item"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  insertAtCursor(`[@${p.citeKey}]`);
                  setCitePicker(false);
                  setCiteQuery('');
                }}
              >
                {topicPaperIds.has(p.id) && <span className="in-topic-dot" title={t('在本主题库中')} />} <b>({inTextCitation(p)})</b> {p.title}
              </div>
            ))}
          </div>
        </div>
      )}
      {!active ? (
        <div className="muted pad">{t('点击 + 新建 Memo 或写作稿')}</div>
      ) : preview ? (
        <div className="md-preview" dangerouslySetInnerHTML={{ __html: rendered }} />
      ) : (
        <textarea
          ref={taRef}
          className="editor"
          value={text}
          onChange={(e) => change(e.target.value)}
          onBlur={flush}
          placeholder={t('在这里写 Memo 或论文…\n\n· 支持 Markdown（# 标题、- 列表、> 引用、**粗体**）\n· 用 [@引用键] 插入引用，预览时自动生成 (作者, 年份) 和参考文献\n· 可直接把左侧摘录卡片拖进来\n· 「由分类生成大纲」会把分类/标注/摘录整理成草稿')}
          spellCheck={false}
        />
      )}
      <div className="w-foot muted small">
        {active ? `${active.kind === 'memo' ? 'Memo' : t('写作稿')} · ${t('{n} 字', { n: words })} · ${t('自动保存于 {time}', { time: new Date(active.updatedAt).toLocaleTimeString() })}` : ''}
      </div>
    </div>
  );
});

export default WritingPanel;
