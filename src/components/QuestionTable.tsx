import { useEffect, useRef, useState } from 'react';
import { db, type Paper, type QuestionLink, type QuestionRole, type ResearchQuestion } from '../db';
import { deleteQuestion, ROLE_COLOR, roleLabel, ROLES, unlink, updateLink, updateQuestion, wouldLoop } from '../lib/questions';
import { confirmDialog, useStore } from '../store';
import Icon from './Icon';
import { t } from '../i18n';

const DT_Q = 'application/x-rr-question';
const DT_L = 'application/x-rr-qlink';

/** A spreadsheet-like cell: shows text, turns into an editor on click. Enter saves, Shift+Enter = new line, Esc cancels. */
function EditCell({ value, onSave, placeholder, bold, multiline = true, autoEdit, onDone }: { value: string; onSave: (v: string) => void; placeholder?: string; bold?: boolean; multiline?: boolean; autoEdit?: boolean; onDone?: (v: string) => void }) {
  const [editing, setEditing] = useState(!!autoEdit);
  const [v, setV] = useState(value);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setV(value), [value]);
  useEffect(() => { if (autoEdit) setEditing(true); }, [autoEdit]);
  useEffect(() => { if (editing) ref.current?.focus({ preventScroll: true }); }, [editing]);
  useEffect(() => {
    const el = ref.current;
    if (editing && el) {
      el.style.height = 'auto';
      el.style.height = el.scrollHeight + 'px';
    }
  }, [editing, v]);
  if (!editing)
    return (
      <div className={'qt-cell-text' + (bold ? ' bold' : '') + (value ? '' : ' empty')} onClick={() => setEditing(true)} title={value || undefined}>
        {value || placeholder}
      </div>
    );
  const done = (save: boolean) => {
    setEditing(false);
    if (save && v !== value) onSave(v);
    else setV(value);
    onDone?.(save ? v : value);
  };
  return (
    <textarea
      ref={ref}
      className={'qt-edit' + (bold ? ' bold' : '')}
      rows={1}
      value={v}
      placeholder={placeholder}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setV(multiline ? e.target.value : e.target.value.replace(/\n/g, ' '))}
      onBlur={() => done(true)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), done(true));
        if (e.key === 'Escape') (e.preventDefault(), done(false));
      }}
    />
  );
}

const COLS = [
  { key: 'tree', label: '研究问题 / 论文', w: 380 },
  { key: 'role', label: '角色', w: 110 },
  { key: 'text', label: '结论 / 备注', w: 360 },
  { key: 'author', label: '作者', w: 130 },
  { key: 'year', label: '年份', w: 60 },
  { key: 'journal', label: '期刊', w: 160 },
  { key: 'page', label: '页', w: 50 },
  { key: 'act', label: '', w: 96 },
] as const;

function loadWidths(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem('rr.qColW') || '{}');
  } catch {
    return {};
  }
}

export default function QuestionTable({
  questions,
  links,
  paperMap,
  selected,
  onSelect,
  onAddChild,
  onAddPaper,
  editId,
  onEditDone,
  filter,
  collapsed,
  setCollapsed,
}: {
  questions: ResearchQuestion[];
  links: QuestionLink[];
  paperMap: Map<string, Paper>;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onAddChild: (parentId: string | null) => void;
  onAddPaper: (questionId: string) => void;
  editId?: string | null;
  onEditDone?: () => void;
  filter: string;
  collapsed: Set<string>;
  setCollapsed: (s: Set<string>) => void;
}) {
  const openPaper = useStore((s) => s.openPaper);
  const [widths, setWidths] = useState<Record<string, number>>(loadWidths);
  const [dropOn, setDropOn] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  // keep the selected row in view (the selection may come from the whiteboard)
  useEffect(() => {
    wrapRef.current?.querySelector('tr.sel')?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  const w = (k: string) => widths[k] ?? COLS.find((c) => c.key === k)!.w;

  const startResize = (e: React.MouseEvent, key: string) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX,
      w0 = w(key);
    document.body.classList.add('col-resizing');
    const move = (ev: MouseEvent) => setWidths((s) => ({ ...s, [key]: Math.max(40, Math.round(w0 + ev.clientX - x0)) }));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.classList.remove('col-resizing');
      setWidths((s) => (localStorage.setItem('rr.qColW', JSON.stringify(s)), s));
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const toggle = (id: string) => {
    const n = new Set(collapsed);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setCollapsed(n);
  };

  // ---- filtering: keep a question if it, a descendant, or one of its papers matches ----
  const f = filter.trim().toLowerCase();
  const paperText = (l: QuestionLink) => {
    const p = paperMap.get(l.paperId);
    return p ? `${p.title} ${p.authors.join(' ')} ${p.year ?? ''} ${p.journal ?? ''} ${l.finding} ${roleLabel(l.role)}`.toLowerCase() : '';
  };
  const linkMatch = (l: QuestionLink) => !f || paperText(l).includes(f);
  const memo = new Map<string, boolean>();
  const qMatch = (q: ResearchQuestion): boolean => {
    if (!f) return true;
    if (memo.has(q.id)) return memo.get(q.id)!;
    const r =
      `${q.text} ${q.note}`.toLowerCase().includes(f) ||
      links.some((l) => l.questionId === q.id && linkMatch(l)) ||
      questions.some((c) => c.parentId === q.id && qMatch(c));
    memo.set(q.id, r);
    return r;
  };

  // ---- drag & drop: drop a question on another to make it a sub-question; drop a paper row on a question to move it ----
  const onDragOverQ = (e: React.DragEvent, qid: string | null) => {
    if (e.dataTransfer.types.includes(DT_Q) || e.dataTransfer.types.includes(DT_L)) {
      e.preventDefault();
      e.stopPropagation();
      setDropOn(qid ?? '__root__');
    }
  };
  const onDropQ = async (e: React.DragEvent, qid: string | null) => {
    e.preventDefault();
    e.stopPropagation();
    setDropOn(null);
    const dq = e.dataTransfer.getData(DT_Q);
    if (dq) {
      if (dq !== qid && !wouldLoop(questions, dq, qid)) await updateQuestion(dq, { parentId: qid, order: Date.now() });
      return;
    }
    const dl = e.dataTransfer.getData(DT_L);
    if (dl && qid) {
      const l = links.find((x) => x.id === dl);
      if (!l || l.questionId === qid) return;
      const dup = links.find((x) => x.questionId === qid && x.paperId === l.paperId);
      if (dup) await db.questionLinks.delete(l.id); // already there: just remove from the old question
      else await updateLink(l.id, { questionId: qid });
      if (collapsed.has(qid)) toggle(qid);
    }
  };

  const rows: JSX.Element[] = [];
  const renderQ = (q: ResearchQuestion, depth: number, num: string) => {
    if (!qMatch(q)) return;
    const kids = questions.filter((c) => c.parentId === q.id).sort((a, b) => a.order - b.order);
    const qLinks = links
      .filter((l) => l.questionId === q.id && paperMap.has(l.paperId))
      .sort((a, b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role) || a.createdAt - b.createdAt);
    const isOpen = !collapsed.has(q.id) || !!f;
    const hasKids = kids.length + qLinks.length > 0;
    const sel = selected === 'q:' + q.id;
    rows.push(
      <tr
        key={'q' + q.id}
        className={'qt-qrow' + (depth === 0 ? ' top' : '') + (sel ? ' sel' : '') + (dropOn === q.id ? ' drop' : '')}
        onClick={(e) => (e.stopPropagation(), onSelect('q:' + q.id))}
        onDragOver={(e) => onDragOverQ(e, q.id)}
        onDragLeave={() => setDropOn(null)}
        onDrop={(e) => onDropQ(e, q.id)}
      >
        <td className="qt-tree">
          <div className="qt-tree-in" style={{ paddingLeft: depth * 20 }}>
            <span className="qt-grip" draggable onDragStart={(e) => (e.dataTransfer.setData(DT_Q, q.id), (e.dataTransfer.effectAllowed = 'move'))} title={t('拖到另一个问题上，变成它的子问题')}>
              <Icon name="grip" size={12} />
            </span>
            <span className="qt-caret" onClick={(e) => (e.stopPropagation(), hasKids && toggle(q.id))}>
              {hasKids ? <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={12} /> : null}
            </span>
            <span className="qt-num">{num}</span>
            <EditCell
              value={q.text}
              bold
              multiline={false}
              placeholder={t('输入研究问题，回车确定')}
              autoEdit={q.id === editId}
              onSave={(v) => v.trim() && updateQuestion(q.id, { text: v.trim() })}
              onDone={(v) => {
                if (q.id === editId) onEditDone?.();
                if (!v.trim() && !q.text && !qLinks.length && !kids.length) deleteQuestion(q.id); // a new row left empty disappears
              }}
            />
          </div>
        </td>
        <td className="qt-muted">{qLinks.length ? t('{n} 篇', { n: qLinks.length }) : ''}</td>
        <td><EditCell value={q.note} placeholder={t('备注 / 目前的认识…')} onSave={(v) => updateQuestion(q.id, { note: v })} /></td>
        <td colSpan={4} />
        <td className="qt-act">
          <button className="mini" title={t('添加子问题')} onClick={(e) => (e.stopPropagation(), onAddChild(q.id))}><Icon name="plus" size={13} /></button>
          <button className="mini" title={t('添加论文')} onClick={(e) => (e.stopPropagation(), onAddPaper(q.id))}><Icon name="fileText" size={13} /></button>
          <button
            className="mini"
            title={t('删除')}
            onClick={async (e) => {
              e.stopPropagation();
              if (await confirmDialog(t('删除研究问题'), t('删除「{name}」？子问题会移到上一级，论文本身不会被删除。', { name: q.text.slice(0, 40) }))) deleteQuestion(q.id);
            }}
          >
            <Icon name="x" size={13} />
          </button>
        </td>
      </tr>,
    );
    if (!isOpen) return;
    for (const l of qLinks) {
      if (!linkMatch(l) && !`${q.text} ${q.note}`.toLowerCase().includes(f)) continue;
      const p = paperMap.get(l.paperId)!;
      const psel = selected === 'p:' + p.id;
      rows.push(
        <tr key={'l' + l.id} className={'qt-prow' + (psel ? ' sel' : '')} onClick={(e) => (e.stopPropagation(), onSelect('p:' + p.id))} onDoubleClick={() => p.hasFile && openPaper(p.id, l.page)}>
          <td className="qt-tree">
            <div className="qt-tree-in" style={{ paddingLeft: depth * 20 + 34 }}>
              <span className="qt-grip" draggable onDragStart={(e) => (e.dataTransfer.setData(DT_L, l.id), (e.dataTransfer.effectAllowed = 'move'))} title={t('拖到另一个问题上')}>
                <Icon name="grip" size={12} />
              </span>
              <span className="qt-dot" style={{ background: ROLE_COLOR[l.role] }} />
              <span className="qt-ptitle" title={p.title}>{p.title}</span>
            </div>
          </td>
          <td>
            <select className="qt-role" value={l.role} style={{ color: ROLE_COLOR[l.role] }} onClick={(e) => e.stopPropagation()} onChange={(e) => updateLink(l.id, { role: e.target.value as QuestionRole })}>
              {ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
            </select>
          </td>
          <td><EditCell value={l.finding} placeholder={t('结论 / 贡献…')} onSave={(v) => updateLink(l.id, { finding: v })} /></td>
          <td className="qt-muted qt-clip" title={p.authors.join('; ')}>{p.authors.map((a) => a.split(',')[0]).slice(0, 2).join(', ')}{p.authors.length > 2 ? ' et al.' : ''}</td>
          <td className="qt-muted">{p.year ?? ''}</td>
          <td className="qt-muted qt-clip" title={p.journal}>{p.journal ?? ''}</td>
          <td>{l.page ? <button className="link-btn small" disabled={!p.hasFile} onClick={(e) => (e.stopPropagation(), openPaper(p.id, l.page))}>p.{l.page}</button> : ''}</td>
          <td className="qt-act">
            {p.hasFile && <button className="mini" title={t('阅读 PDF')} onClick={(e) => (e.stopPropagation(), openPaper(p.id, l.page))}><Icon name="book" size={13} /></button>}
            <button className="mini" title={t('从这个问题移除')} onClick={(e) => (e.stopPropagation(), unlink(l.id))}><Icon name="x" size={13} /></button>
          </td>
        </tr>,
      );
    }
    kids.forEach((c, i) => renderQ(c, depth + 1, `${num}.${i + 1}`));
  };
  questions
    .filter((q) => !q.parentId || !questions.some((x) => x.id === q.parentId))
    .sort((a, b) => a.order - b.order)
    .forEach((q, i) => renderQ(q, 0, String(i + 1)));

  return (
    <div ref={wrapRef} className={'qt-wrap' + (dropOn === '__root__' ? ' drop' : '')} onClick={() => onSelect(null)} onDragOver={(e) => onDragOverQ(e, null)} onDragLeave={() => setDropOn(null)} onDrop={(e) => onDropQ(e, null)}>
      <table className="qt">
        <colgroup>{COLS.map((c) => <col key={c.key} style={{ width: w(c.key) }} />)}</colgroup>
        <thead>
          <tr>
            {COLS.map((c) => (
              <th key={c.key}>
                {c.label && t(c.label)}
                {c.key !== 'act' && <span className="col-resize" onMouseDown={(e) => startResize(e, c.key)} onDoubleClick={() => setWidths((s) => { const n = { ...s }; delete n[c.key]; localStorage.setItem('rr.qColW', JSON.stringify(n)); return n; })} />}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{rows}</tbody>
      </table>
      {!rows.length && f && <div className="muted small pad">{t('没有匹配的行')}</div>}
      <div className="qt-addrow" onClick={(e) => (e.stopPropagation(), onAddChild(null))}>
        <Icon name="plus" size={13} /> {t('新研究问题')}
      </div>
    </div>
  );
}
