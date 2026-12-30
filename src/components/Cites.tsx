import { useLayoutEffect, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Card, CardLink, Paper } from '../db';
import { addCite, deleteLink, paperLabel, sourceCardFor, takeOut, updateLink } from '../lib/cards';
import { CITE_H, citeLabel, type TagLayout } from '../lib/cites';
import Icon from './Icon';
import { t } from '../i18n';

type Maps = { cards: Map<string, Card>; paperMap: Map<string, Paper>; onOpenPdf: (paperId: string, page?: number) => void };
const paperOf = (l: CardLink, { cards, paperMap }: Pick<Maps, 'cards' | 'paperMap'>) => {
  const id = cards.get(l.from)?.paperId;
  return id ? paperMap.get(id) : undefined;
};

/** the small tags on a board card, at the places worked out for them */
export function CiteTags({ layout, className, onOpen }: { layout: TagLayout; className: string; onOpen: (at: DOMRect) => void }) {
  const open = (e: React.MouseEvent) => (e.stopPropagation(), onOpen(e.currentTarget.getBoundingClientRect()));
  const stop = (e: React.MouseEvent) => e.stopPropagation();
  const end = layout.more ?? layout.tags[layout.tags.length - 1];
  return (
    <span className={'gb-cites ' + className} style={{ width: end && layout.inline ? end.x + end.w : undefined, height: layout.lines * CITE_H }}>
      {layout.tags.map((g) => (
        <button key={g.l.id} className={'gb-cite' + (g.l.tone === 'refutes' ? ' refutes' : '')} style={{ left: g.x, top: g.line * CITE_H + 1, width: g.w }} title={g.text + (g.l.quote ? `\n“${g.l.quote}”` : '')} onClick={open} onDoubleClick={stop}>
          {g.text}
        </button>
      ))}
      {layout.more && (
        <button className="gb-cite" style={{ left: layout.more.x, top: layout.more.line * CITE_H + 1, width: layout.more.w }} onClick={open} onDoubleClick={stop}>
          +{layout.more.n}
        </button>
      )}
    </span>
  );
}

/** what a tag opens on the board: each citation of that place with its wording */
export function CitePop({ at, list, maps, viewOnly, onClose, onEdit, onTakeOut, onRemove }: {
  at: DOMRect;
  list: CardLink[];
  maps: Maps;
  viewOnly: boolean;
  onClose: () => void;
  onEdit: () => void;
  onTakeOut: (l: CardLink) => void;
  onRemove: (l: CardLink) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const w = el.offsetWidth, h = el.offsetHeight;
    el.style.left = Math.max(8, Math.min(innerWidth - w - 8, at.left)) + 'px';
    el.style.top = (at.bottom + 6 + h > innerHeight - 8 ? Math.max(8, at.top - h - 6) : at.bottom + 6) + 'px';
  });
  useEffect(() => {
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), onClose());
    window.addEventListener('pointerdown', down, true), window.addEventListener('keydown', key, true), window.addEventListener('wheel', down as never, true);
    return () => (window.removeEventListener('pointerdown', down, true), window.removeEventListener('keydown', key, true), window.removeEventListener('wheel', down as never, true));
  });
  return createPortal(
    <div className="cite-pop" ref={ref}>
      {list.map((l) => {
        const p = paperOf(l, maps);
        return (
          <div key={l.id} className={'cite-item' + (l.tone === 'refutes' ? ' refutes' : '')}>
            <b>{citeLabel(l, maps.cards, maps.paperMap)}</b>
            {p && <div className="muted small">{p.title}</div>}
            {l.quote && <div className="cite-quote">{l.quote}</div>}
            <div className="cite-acts">
              {p?.hasFile && <button className="primary" onClick={() => (onClose(), maps.onOpenPdf(p.id, l.page))}>{l.page ? t('打开 PDF 第 {p} 页', { p: l.page }) : t('阅读 PDF')}</button>}
              {!viewOnly && <button onClick={() => (onClose(), onEdit())}>{t('编辑')}</button>}
              {!viewOnly && <button title={t('变成单独的引文卡片，用线连到这里')} onClick={() => (onClose(), onTakeOut(l))}>{t('改成引文卡片')}</button>}
              {!viewOnly && <button className="mini" title={t('移除这条引文')} onClick={() => onRemove(l)}><Icon name="x" size={12} /></button>}
            </div>
          </div>
        );
      })}
    </div>,
    document.body,
  );
}

/** the citations of a card or of one entry, in the details: page and wording can be changed, more can be added */
export function CiteList({ card, row, list, maps, readOnly }: { card: Card; row?: string; list: CardLink[]; maps: Maps; readOnly?: boolean }) {
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const s = q.trim().toLowerCase();
  const hits = s ? [...maps.paperMap.values()].filter((x) => (x.title + ' ' + x.authors.join(' ') + ' ' + (x.year ?? '')).toLowerCase().includes(s)).slice(0, 8) : [];
  // source cards that stand for no paper of the library (a web page, a lecture…) can be cited too
  const others = s ? [...maps.cards.values()].filter((c) => c.kind === 'source' && !c.paperId && c.title.toLowerCase().includes(s)).slice(0, 4) : [];
  const add = async (src: string | Promise<string>) => {
    await addCite(await src, card.id, { toRow: row });
    setAdding(false), setQ('');
  };
  return (
    <div className="cite-list">
      {list.map((l) => <CiteEdit key={l.id} l={l} maps={maps} readOnly={readOnly} />)}
      {!readOnly && !adding && <button className="link-btn small cite-add" onClick={() => setAdding(true)}>{t('＋ 引文')}</button>}
      {adding && (
        <div className="cite-find">
          <div className="search-box">
            <Icon name="search" size={14} />
            <input className="search" autoFocus value={q} placeholder={t('搜索文献：标题、作者、年份')} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && (setAdding(false), setQ(''))} onBlur={() => !q && setAdding(false)} />
          </div>
          {hits.map((p) => <div key={p.id} className="qv-match" onClick={() => add(sourceCardFor(p))}><Icon name="plus" size={12} /> <b>{paperLabel(p)}</b> {p.title}</div>)}
          {others.map((c) => <div key={c.id} className="qv-match" onClick={() => add(c.id)}><Icon name="plus" size={12} /> <b>{c.title}</b></div>)}
          {s && !hits.length && !others.length && <div className="muted small">{t('没有找到')}</div>}
        </div>
      )}
    </div>
  );
}

function CiteEdit({ l, maps, readOnly }: { l: CardLink; maps: Maps; readOnly?: boolean }) {
  const p = paperOf(l, maps);
  const [open, setOpen] = useState(false);
  const [quote, setQuote] = useState(l.quote ?? '');
  const [page, setPage] = useState(l.page ? String(l.page) : '');
  useEffect(() => setQuote(l.quote ?? ''), [l.quote]);
  useEffect(() => setPage(l.page ? String(l.page) : ''), [l.page]);
  const savePage = () => {
    const n = parseInt(page, 10);
    const v = n > 0 ? n : undefined;
    setPage(v ? String(v) : '');
    if (v !== l.page) updateLink(l.id, { page: v });
  };
  return (
    <div className={'cite-item' + (l.tone === 'refutes' ? ' refutes' : '')}>
      <div className="cite-line">
        <button className="gb-cite" title={readOnly ? undefined : t('修改页码和原文')} onClick={() => !readOnly && setOpen(!open)}>{citeLabel(l, maps.cards, maps.paperMap)}</button>
        <span className="spacer" />
        {p?.hasFile && <button className="link-btn small" onClick={() => maps.onOpenPdf(p.id, l.page)}>PDF</button>}
        {!readOnly && <button className="mini" title={t('移除这条引文')} onClick={() => deleteLink(l.id)}><Icon name="x" size={12} /></button>}
      </div>
      {!open && l.quote && <div className="cite-quote">{l.quote}</div>}
      {open && !readOnly && (
        <div className="cite-form">
          <textarea rows={3} value={quote} placeholder={t('原文（可留空）')} onChange={(e) => setQuote(e.target.value)} onBlur={() => quote.trim() !== (l.quote ?? '') && updateLink(l.id, { quote: quote.trim() || undefined })} />
          <div className="row gap small">
            <label>{t('页码')} <input className="cite-page" inputMode="numeric" value={page} onChange={(e) => setPage(e.target.value)} onBlur={savePage} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} /></label>
            <label><input type="checkbox" checked={l.tone === 'refutes'} onChange={(e) => updateLink(l.id, { tone: e.target.checked ? 'refutes' : undefined })} /> {t('反驳 / 质疑')}</label>
            <span className="spacer" />
            <button onClick={() => takeOut(l)} title={t('变成单独的引文卡片，用线连到这里')}>{t('改成引文卡片')}</button>
          </div>
        </div>
      )}
    </div>
  );
}
