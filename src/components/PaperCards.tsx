import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { db } from '../db';
import { attachPaper, createCard, defaultKind, deleteLink, freeSpot, kindLabel, placeCard, showsRows, sourceIdFor, updateLink } from '../lib/cards';
import { useCardTypes } from '../lib/cardTypes';
import { useStore } from '../store';
import Icon from './Icon';
import { t } from '../i18n';

const NEW = '__new__';

/** A draft coming from the reader: the selected sentence becomes a row of a card */
export interface CardDraft {
  excerpt: string;
  page?: number;
  nonce: number;
}

/** Cards this paper feeds (through its source card), and a form to feed more (reader and details panel) */
export default function PaperCards({ paperId, draft, onJump }: { paperId: string; draft?: CardDraft | null; onJump?: (page: number) => void }) {
  const setView = useStore((s) => s.setView);
  const setActiveTab = useStore((s) => s.setActiveTab);
  const qNet = useStore((s) => s.qNet);
  const paper = useLiveQuery(() => db.papers.get(paperId), [paperId]);
  const src = sourceIdFor(paperId);
  const out = useLiveQuery(() => db.cardLinks.where('from').equals(src).toArray(), [src]) ?? [];
  const cards = useLiveQuery(() => db.cards.toArray(), []) ?? [];
  const types = useCardTypes((s) => s.types);
  const KINDS = types.map((x) => x.id);
  const [target, setTarget] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [excerpt, setExcerpt] = useState('');
  const [page, setPage] = useState<number | undefined>();
  const [refutes, setRefutes] = useState(false);
  const [row, setRow] = useState(''); // an entry of the chosen card the citation goes to ('' = the excerpt becomes a new entry)
  const [inside, setInside] = useState(() => localStorage.getItem('rr.citeInside') !== '0');
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!draft) return;
    setExcerpt(draft.excerpt);
    setPage(draft.page);
    setOpen(true);
  }, [draft?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const byId = new Map(cards.map((c) => [c.id, c]));
  const targets = cards.filter((c) => c.id !== src && c.kind !== 'source').sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || b.updatedAt - a.updatedAt);
  const choice = target || (targets.length ? '' : NEW);
  const picked = byId.get(choice);
  const rowsOf = picked && showsRows(picked) ? picked.rows.filter((r) => r.text) : [];

  const add = async () => {
    if (!paper) return;
    let id = choice;
    if (choice === NEW) {
      if (!newTitle.trim()) return;
      id = await createCard(defaultKind(), newTitle.trim());
      const s = await freeSpot(qNet, defaultKind());
      await placeCard(qNet, id, s.x, s.y);
    }
    if (!id) return;
    await attachPaper(paper, id, excerpt, page, refutes ? 'refutes' : undefined, { row: rowsOf.some((r) => r.id === row) ? row : undefined, inside });
    setTarget('');
    setRow('');
    setNewTitle('');
    setExcerpt('');
    setPage(undefined);
    setRefutes(false);
    setOpen(false);
  };

  const show = (cardId: string) => {
    setView({ kind: 'questions', focus: cardId, nonce: Date.now() });
    setActiveTab('main');
  };

  return (
    <div className="pq">
      {!out.length && !open && <div className="muted small pad">{t('把这篇论文的要点放进卡片：选中 PDF 里的句子点「加入卡片」，句子会成为一张理解卡片的条目，并由这篇论文的来源卡片连过去。')}</div>}
      {out
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((l) => {
          const c = byId.get(l.to);
          if (!c) return null;
          const row = l.toRow ? c.rows.find((r) => r.id === l.toRow) : undefined;
          return (
            <div key={l.id} className={'pq-card pc'} style={{ borderLeftColor: l.tone === 'refutes' ? '#dc2626' : undefined }}>
              <div className="pq-path">{kindLabel(c.kind)}</div>
              <div className="pq-q" onClick={() => show(c.id)} title={t('在卡片网络中查看')}>{c.title || t('（无标题）')}</div>
              {row && <div className="pc-row">“{row.text}”</div>}
              {l.quote && <div className="cite-quote">{l.quote}</div>}
              <div className="pq-row">
                <button className={'pq-role' + (l.tone === 'refutes' ? ' on refutes' : '')} onClick={() => updateLink(l.id, l.tone === 'refutes' ? { tone: undefined } : { tone: 'refutes' })}>{t('反驳 / 质疑')}</button>
                {(l.page ?? row?.page) && onJump && <button className="link-btn small" onClick={() => onJump((l.page ?? row?.page)!)}>p.{l.page ?? row?.page}</button>}
                <div className="spacer" />
                <button className="mini" title={l.inside ? t('移除这条引文') : t('删除连线')} onClick={() => deleteLink(l.id)}><Icon name="x" size={13} /></button>
              </div>
            </div>
          );
        })}

      {open ? (
        <div className="pq-form">
          <div className="pq-form-title">{t('加入卡片')}</div>
          <select value={choice} onChange={(e) => (setTarget(e.target.value), setRow(''))}>
            {targets.length > 0 && <option value="" disabled>{t('选择卡片…')}</option>}
            {KINDS.filter((k) => k !== 'source').map((k) => {
              const ts = targets.filter((c) => c.kind === k);
              return ts.length ? (
                <optgroup key={k} label={kindLabel(k)}>
                  {ts.map((c) => <option key={c.id} value={c.id}>{(c.title || t('（无标题）')) + (out.some((l) => l.to === c.id) ? ' ✓' : '')}</option>)}
                </optgroup>
              ) : null;
            })}
            <option value={NEW}>{t('＋ 新卡片…')}</option>
          </select>
          {choice === NEW && <input autoFocus value={newTitle} placeholder={t('卡片标题，例如：街路景观的连续性')} onChange={(e) => setNewTitle(e.target.value)} />}
          {rowsOf.length > 0 && (
            <select value={row} onChange={(e) => setRow(e.target.value)} title={t('附到哪一条')}>
              <option value="">{excerpt.trim() ? t('摘录成为新的一条') : t('附到整张卡片')}</option>
              <optgroup label={t('附到已有的一条')}>
                {rowsOf.map((r) => <option key={r.id} value={r.id}>{r.text.slice(0, 60)}</option>)}
              </optgroup>
            </select>
          )}
          <textarea rows={3} value={excerpt} placeholder={row ? t('原文（可留空）') : t('摘录或结论（成为卡片的一条；可留空）')} onChange={(e) => setExcerpt(e.target.value)} />
          <label className="row gap small"><input type="checkbox" checked={inside} onChange={(e) => (setInside(e.target.checked), localStorage.setItem('rr.citeInside', e.target.checked ? '1' : '0'))} /> {t('引文附在卡片里（小标签），不另放引文卡片')}</label>
          <label className="row gap small"><input type="checkbox" checked={refutes} onChange={(e) => setRefutes(e.target.checked)} /> {t('反驳 / 质疑（红线）')}</label>
          {page && <div className="muted small">{t('来自第 {p} 页', { p: page })}</div>}
          <div className="row gap end">
            <button onClick={() => (setOpen(false), setExcerpt(''), setPage(undefined))}>{t('取消')}</button>
            <button className="primary" disabled={choice === NEW ? !newTitle.trim() : !choice} onClick={add}>{t('添加')}</button>
          </div>
        </div>
      ) : (
        <button className="pq-add" onClick={() => setOpen(true)}><Icon name="plus" size={13} /> {t('加入卡片')}</button>
      )}
    </div>
  );
}
