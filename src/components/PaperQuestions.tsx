import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { db, type QuestionRole } from '../db';
import { createQuestion, lastNet, linkPaper, netOf, questionTree, ROLE_COLOR, roleLabel, ROLES, unlink, updateLink } from '../lib/questions';
import { useStore } from '../store';
import Icon from './Icon';
import { t } from '../i18n';

const NEW = '__new__';

/** A draft coming from the reader: selected text becomes the finding */
export interface QuestionDraft {
  finding: string;
  page?: number;
  nonce: number;
}

function LinkFinding({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <textarea
      className="pq-finding"
      rows={2}
      value={v}
      placeholder={t('这篇论文对该问题的结论 / 贡献（一两句话）')}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== value && onSave(v)}
    />
  );
}

/** Research questions a paper belongs to, and a form to attach it to more (used in the reader and in details) */
export default function PaperQuestions({ paperId, draft, onJump }: { paperId: string; draft?: QuestionDraft | null; onJump?: (page: number) => void }) {
  const setView = useStore((s) => s.setView);
  const setActiveTab = useStore((s) => s.setActiveTab);
  const questions = useLiveQuery(() => db.questions.toArray(), []) ?? [];
  const nets = (useLiveQuery(() => db.questionNets.toArray(), []) ?? []).sort((a, b) => a.order - b.order);
  const [newNet, setNewNet] = useState(lastNet);
  const links = useLiveQuery(() => db.questionLinks.where('paperId').equals(paperId).toArray(), [paperId]) ?? [];
  const [qid, setQid] = useState('');
  const [newText, setNewText] = useState('');
  const [newParent, setNewParent] = useState('');
  const [role, setRole] = useState<QuestionRole>('supports');
  const [finding, setFinding] = useState('');
  const [page, setPage] = useState<number | undefined>();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!draft) return;
    setFinding(draft.finding);
    setPage(draft.page);
    setOpen(true);
  }, [draft?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const tree = questionTree(questions);
  const multi = nets.length > 1;
  const netName = (id: string) => nets.find((n) => n.id === id)?.name ?? '';
  // questions grouped by network, each in tree order
  const groups = (multi ? nets : [{ id: '', name: '' }]).map((n) => ({ net: n, items: multi ? questionTree(questions.filter((q) => netOf(q) === n.id)) : tree }));
  const newNetId = nets.some((n) => n.id === newNet) ? newNet : nets[0]?.id;
  const parentChoices = multi ? questionTree(questions.filter((q) => netOf(q) === newNetId)) : tree;
  const linked = new Set(links.map((l) => l.questionId));
  const qText = (id: string) => questions.find((q) => q.id === id)?.text ?? '';
  const path = (id: string) => {
    const parts: string[] = [];
    let cur = questions.find((q) => q.id === id)?.parentId ?? null;
    while (cur) {
      const q = questions.find((x) => x.id === cur);
      if (!q) break;
      parts.unshift(q.text);
      cur = q.parentId;
    }
    const q = questions.find((x) => x.id === id);
    if (multi && q) parts.unshift(netName(netOf(q)));
    return parts.join(' › ');
  };

  const choice = qid || (tree.length ? '' : NEW);
  const canAdd = (choice === NEW ? newText.trim() : choice) && true;

  const add = async () => {
    let id = choice;
    if (choice === NEW) {
      if (!newText.trim()) return;
      id = await createQuestion(newText, newParent || null, newNetId);
    }
    if (!id) return;
    await linkPaper(id, paperId, role, finding.trim(), page);
    setQid('');
    setNewText('');
    setFinding('');
    setPage(undefined);
    setOpen(false);
  };

  const openNet = (questionId: string) => {
    setView({ kind: 'questions', focus: questionId, nonce: Date.now() });
    setActiveTab('main');
  };

  return (
    <div className="pq">
      {!links.length && !open && <div className="muted small pad">{t('把这篇论文挂到研究问题上：它提出了什么问题、支持或反驳了什么、用了什么方法。一篇篇积累，就会形成问题网络。')}</div>}
      {links
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((l) => (
          <div key={l.id} className="pq-card" style={{ borderLeftColor: ROLE_COLOR[l.role] }}>
            {path(l.questionId) && <div className="pq-path">{path(l.questionId)}</div>}
            <div className="pq-q" onClick={() => openNet(l.questionId)} title={t('在问题网络中查看')}>{qText(l.questionId)}</div>
            <div className="pq-row">
              <select value={l.role} onChange={(e) => updateLink(l.id, { role: e.target.value as QuestionRole })} style={{ color: ROLE_COLOR[l.role] }}>
                {ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
              </select>
              {l.page && onJump && <button className="link-btn small" onClick={() => onJump(l.page!)}>p.{l.page}</button>}
              <div className="spacer" />
              <button className="mini" title={t('从这个问题移除')} onClick={() => unlink(l.id)}><Icon name="x" size={13} /></button>
            </div>
            <LinkFinding value={l.finding} onSave={(v) => updateLink(l.id, { finding: v })} />
          </div>
        ))}

      {open ? (
        <div className="pq-form">
          <div className="pq-form-title">{t('加入研究问题')}</div>
          <select value={choice} onChange={(e) => setQid(e.target.value)}>
            {tree.length > 0 && <option value="" disabled>{t('选择研究问题…')}</option>}
            {groups.map(({ net, items }) => {
              const opts = items.map(({ q, depth }) => <option key={q.id} value={q.id}>{'　'.repeat(depth) + (q.text || t('（未命名问题）')) + (linked.has(q.id) ? ' ✓' : '')}</option>);
              return multi ? (items.length ? <optgroup key={net.id} label={net.name}>{opts}</optgroup> : null) : opts;
            })}
            <option value={NEW}>{t('＋ 新的研究问题…')}</option>
          </select>
          {choice === NEW && (
            <>
              <textarea rows={2} autoFocus value={newText} placeholder={t('例如：街路景观的连续性如何定量评价？')} onChange={(e) => setNewText(e.target.value)} />
              {multi && (
                <select value={newNetId} onChange={(e) => (setNewNet(e.target.value), setNewParent(''))}>
                  {nets.map((n) => <option key={n.id} value={n.id}>{t('网络：') + n.name}</option>)}
                </select>
              )}
              {parentChoices.length > 0 && (
                <select value={newParent} onChange={(e) => setNewParent(e.target.value)}>
                  <option value="">{t('作为独立问题（顶层）')}</option>
                  {parentChoices.map(({ q, depth }) => <option key={q.id} value={q.id}>{t('作为子问题：') + '　'.repeat(depth) + q.text}</option>)}
                </select>
              )}
            </>
          )}
          <div className="pq-roles">
            {ROLES.map((r) => (
              <button key={r} className={'pq-role' + (role === r ? ' on' : '')} style={role === r ? { background: ROLE_COLOR[r], borderColor: ROLE_COLOR[r] } : { color: ROLE_COLOR[r] }} onClick={() => setRole(r)}>
                {roleLabel(r)}
              </button>
            ))}
          </div>
          <textarea rows={3} value={finding} placeholder={t('这篇论文对该问题的结论 / 贡献（一两句话）')} onChange={(e) => setFinding(e.target.value)} />
          {page && <div className="muted small">{t('来自第 {p} 页', { p: page })}</div>}
          <div className="row gap end">
            <button onClick={() => (setOpen(false), setFinding(''), setPage(undefined))}>{t('取消')}</button>
            <button className="primary" disabled={!canAdd} onClick={add}>{t('添加')}</button>
          </div>
        </div>
      ) : (
        <button className="pq-add" onClick={() => setOpen(true)}><Icon name="plus" size={13} /> {t('加入研究问题')}</button>
      )}
    </div>
  );
}
