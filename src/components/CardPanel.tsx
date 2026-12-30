import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import { firstImage, removeCardImage, setCardImage } from '../lib/cardImages';
import type { Card, CardLink, Paper } from '../db';
import { useCardTypes } from '../lib/cardTypes';
import { addRow, cardColor, TOPIC_COLORS, cleanUrl, safeUrl, deleteCard, deleteLink, deleteRow, kindLabel, linkCards, moveRow, paperLabel, updateCard, updateLink, updateRow } from '../lib/cards';
import { confirmDialog } from '../store';
import Icon from './Icon';
import { CiteList } from './Cites';
import { citesByPlace } from '../lib/cites';
import { RichEdit, RichText } from './Rich';
import { PaperBibFields } from './PaperDetails';
import { t } from '../i18n';

/** the card's web address: typed freely, cleaned up when leaving the field, opened in the browser */
function UrlField({ card }: { card: Card }) {
  const [v, setV] = useState(card.url ?? '');
  useEffect(() => setV(card.url ?? ''), [card.url]);
  const save = () => {
    const u = cleanUrl(v);
    setV(u);
    if (u !== (card.url ?? '')) updateCard(card.id, { url: u || undefined });
  };
  const href = safeUrl(card.url);
  return (
    <div className="cp-url">
      <input type="url" value={v} placeholder={t('https://… 或 DOI')} onChange={(e) => setV(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} />
      {href && (
        <a className="mini" href={href} target="_blank" rel="noreferrer" title={t('在浏览器中打开')}>
          <Icon name="external" size={13} />
        </a>
      )}
    </div>
  );
}

/** the card's picture: choose a file, drop one or paste one; shown on the board instead of the entries */
function ImageField({ card }: { card: Card }) {
  const img = useLiveQuery(() => (card.image ? db.cardImages.get(card.image.id) : undefined), [card.image?.id]);
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const put = async (f: Blob | null) => {
    if (!f) return;
    setBusy(true);
    try {
      await setCardImage(card.id, f);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className={'cp-image' + (over ? ' over' : '')}
      tabIndex={0}
      onPaste={(e) => {
        const f = firstImage(e.clipboardData?.files);
        if (f) (e.preventDefault(), put(f));
      }}
      onDragOver={(e) => e.dataTransfer.types.includes('Files') && (e.preventDefault(), setOver(true))}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const f = firstImage(e.dataTransfer.files);
        if (f) (e.preventDefault(), put(f));
      }}
    >
      {img ? <img src={img.data} alt="" /> : <div className="muted small">{busy ? t('正在处理图片…') : t('把图片拖到这里，或点这里后按 Ctrl+V 粘贴')}</div>}
      <div className="row gap">
        <button onClick={() => input.current?.click()}>{card.image ? t('换一张图片…') : t('选择图片…')}</button>
        {card.image && <button onClick={() => removeCardImage(card)}>{t('删除图片')}</button>}
        {card.image && <span className="muted small">{card.image.w} × {card.image.h}</span>}
      </div>
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => (put(firstImage(e.target.files)), (e.target.value = ''))} />
    </div>
  );
}

function Field({ value, onSave, rows = 1, placeholder, className }: { value: string; onSave: (v: string) => void; rows?: number; placeholder?: string; className?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return <textarea className={className} rows={rows} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onSave(v)} />;
}

/** details of one card, in the right-hand panel */
export default function CardPanel({
  card,
  cards,
  links,
  paperMap,
  onBoard,
  boards,
  onSelect,
  onOpenPdf,
  onPlace,
  onRemoveFromBoard,
}: {
  card: Card;
  cards: Map<string, Card>;
  links: CardLink[];
  paperMap: Map<string, Paper>;
  onBoard: boolean | null;
  boards: string[];
  onSelect: (id: string | null) => void;
  onOpenPdf: (paperId: string, page?: number) => void;
  onPlace: () => void;
  onRemoveFromBoard: () => void;
}) {
  const types = useCardTypes((s) => s.types);
  const KINDS = types.map((x) => x.id);
  const [paperQuery, setPaperQuery] = useState('');
  const [target, setTarget] = useState('');
  const c = card;
  const p = c.paperId ? paperMap.get(c.paperId) : undefined;
  const inc = links.filter((l) => l.to === c.id && cards.has(l.from) && !l.inside); // the citations inside have their own lists
  const outg = links.filter((l) => l.from === c.id && cards.has(l.to));
  const cites = citesByPlace(links, cards);
  const maps = { cards, paperMap, onOpenPdf };
  const hiddenRows = c.kind === 'topic' || c.asText || c.asImage ? c.rows.flatMap((r) => cites.get(c.id + '|' + r.id) ?? []) : [];
  const name = (id: string) => (id.includes('|f:') ? t('注释框') : cards.get(id)?.title || kindLabel(cards.get(id)?.kind ?? ''));
  const rowText = (cardId: string, rowId?: string) => (rowId ? cards.get(cardId)?.rows.find((r) => r.id === rowId)?.text : undefined);
  const hits = paperQuery.trim()
    ? [...paperMap.values()].filter((x) => (x.title + ' ' + x.authors.join(' ') + ' ' + (x.year ?? '')).toLowerCase().includes(paperQuery.trim().toLowerCase())).slice(0, 8)
    : [];
  const others = [...cards.values()].filter((x) => x.id !== c.id).sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.title.localeCompare(b.title));

  const linkRow = (l: CardLink, dir: 'in' | 'out') => {
    const other = dir === 'in' ? l.from : l.to;
    const here = rowText(c.id, dir === 'in' ? l.toRow : l.fromRow);
    return (
      <div key={l.id} className={'cp-link ' + (cards.get(other)?.kind ?? '') + (l.tone === 'refutes' ? ' refutes' : '')}>
        <span className="cp-link-name" onClick={() => onSelect(other)}>{dir === 'in' ? '← ' : '→ '}{name(other)}</span>
        {here && <span className="muted small">{t('（本卡：{r}）', { r: here.slice(0, 24) })}</span>}
        {l.inside && <span className="muted small">{t('（附在卡片里）')}</span>}
        {l.label && <span className="cp-link-label">{l.label}</span>}
        <div className="spacer" />
        <button className="mini" title={l.tone === 'refutes' ? t('取消「反驳 / 质疑」') : t('标为反驳 / 质疑（红线）')} onClick={() => updateLink(l.id, l.tone === 'refutes' ? { tone: undefined } : { tone: 'refutes' })}>{l.tone === 'refutes' ? '✕' : '±'}</button>
        <button className="mini" title={t('删除连线')} onClick={() => deleteLink(l.id)}><Icon name="x" size={12} /></button>
      </div>
    );
  };

  return (
    <div className="qv-panel-body cp">
      <div className="seg cp-kinds">
        {types.map((ty) => <button key={ty.id} className={c.kind === ty.id ? 'on' : ''} style={c.kind === ty.id ? { background: cardColor(c), borderColor: cardColor(c), color: '#fff' } : undefined} onClick={() => updateCard(c.id, { kind: ty.id })}>{ty.name}</button>)}
      </div>
      <Field key={'t' + c.id} className="cp-title" value={c.title} placeholder={t('标题')} onSave={(v) => updateCard(c.id, { title: v.trim() })} />
      {c.kind === 'topic' && (
        <div className="cp-colors small muted">
          {t('颜色')}
          <button className={'gb-fc' + (!c.color ? ' on' : '')} style={{ background: types.find((x) => x.id === 'topic')?.color }} title={t('默认颜色')} onClick={() => updateCard(c.id, { color: undefined })} />
          {Object.entries(TOPIC_COLORS).map(([k, [hex, n]]) => (
            <button key={k} className={'gb-fc' + (c.color === k ? ' on' : '')} style={{ background: hex }} title={t(n)} onClick={() => updateCard(c.id, { color: k })} />
          ))}
        </div>
      )}
      {c.kind === 'topic' && (
        <label className="cp-notitle small muted">
          <input type="checkbox" checked={!!c.titleOnly} onChange={(e) => updateCard(c.id, { titleOnly: e.target.checked ? true : undefined })} /> {t('只显示标题（上下居中），不显示列表和笔记')}
        </label>
      )}
      {!(c.kind === 'topic' && c.titleOnly) && <label className="cp-notitle small muted">
        <input type="checkbox" checked={!c.noTitle} onChange={(e) => updateCard(c.id, { noTitle: e.target.checked ? undefined : true })} /> {t('在白板上显示标题')}
      </label>}

      {c.kind === 'source' && (
        <div className="field">
          <span>{t('对应文献')}</span>
          {c.paperId ? (
            <div className="cp-paper">
              {p ? <><b>{paperLabel(p)}</b> {p.title}</> : <span className="muted">{t('（文献已删除）')}</span>}
              <div className="row gap" style={{ marginTop: 4 }}>
                {p?.hasFile && <button className="primary" onClick={() => onOpenPdf(p.id)}>{t('阅读 PDF')}</button>}
                <button onClick={() => updateCard(c.id, { paperId: undefined })}>{t('解除关联')}</button>
              </div>
              {p && (
                // the same record as the library's details: a change here shows there, and the other way round
                <div className="cp-bib">
                  <div className="muted small">{t('以下信息与文献库共用，在这里或文献详情里修改都一样。')}</div>
                  <PaperBibFields paper={p} />
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="search-box"><Icon name="search" size={14} /><input className="search" value={paperQuery} placeholder={t('关联文献库中的论文：搜索标题、作者…')} onChange={(e) => setPaperQuery(e.target.value)} /></div>
              {hits.map((x) => (
                <div key={x.id} className="qv-match" onClick={() => (updateCard(c.id, { paperId: x.id, title: c.title || paperLabel(x) }), setPaperQuery(''))}>
                  <Icon name="plus" size={12} /> <b>{paperLabel(x)}</b> {x.title}
                </div>
              ))}
            </>
          )}
        </div>
      )}

      {c.kind !== 'topic' && (
        <div className="seg cp-form">
          <button className={c.asText || c.asImage ? '' : 'on'} onClick={() => updateCard(c.id, { asText: undefined, asImage: undefined })}>{t('条目')}</button>
          <button className={c.asText && !c.asImage ? 'on' : ''} onClick={() => updateCard(c.id, { asText: true, asImage: undefined })}>{t('文本笔记')}</button>
          <button className={c.asImage ? 'on' : ''} onClick={() => updateCard(c.id, { asImage: true, asText: undefined })}>{t('图片')}</button>
        </div>
      )}

      {c.kind !== 'topic' && c.asImage && (
        <div className="field">
          <span>{t('图片（显示在卡片上）')}</span>
          <ImageField key={'i' + c.id} card={c} />
        </div>
      )}

      {c.kind !== 'topic' && !c.asText && !c.asImage && (
        <div className="field">
          <span>{t('条目')} {c.rows.length || ''}</span>
          {c.rows.map((r, i) => (
            <div key={r.id} className="cp-row">
              <Field className="cp-rowtext" value={r.text} rows={2} placeholder={t('一个要点、摘录或结论')} onSave={(v) => (v.trim() ? updateRow(c.id, r.id, v.trim()) : deleteRow(c.id, r.id))} />
              <div className="cp-row-tools">
                {r.page && (() => {
                  const src = c.kind === 'source' ? c : inc.filter((l) => l.toRow === r.id).map((l) => cards.get(l.from)).find((x) => x?.paperId);
                  return src?.paperId ? <button className="link-btn small" onClick={() => onOpenPdf(src.paperId!, r.page)}>p.{r.page}</button> : <span className="muted small">p.{r.page}</span>;
                })()}
                <button className="mini" disabled={i === 0} onClick={() => moveRow(c.id, r.id, -1)}>↑</button>
                <button className="mini" disabled={i === c.rows.length - 1} onClick={() => moveRow(c.id, r.id, 1)}>↓</button>
                <button className="mini" title={t('删除条目')} onClick={() => deleteRow(c.id, r.id)}><Icon name="x" size={12} /></button>
              </div>
              {c.kind !== 'source' && <CiteList card={c} row={r.id} list={cites.get(c.id + '|' + r.id) ?? []} maps={maps} />}
            </div>
          ))}
          <button className="pq-add" onClick={() => addRow(c.id)}><Icon name="plus" size={13} /> {t('添加条目')}</button>
        </div>
      )}

      <div className="field">
        <span>{c.asText && c.kind !== 'topic' ? t('文本笔记（显示在卡片上）') : t('笔记')}</span>
        <RichEdit key={'n' + c.id} value={c.note} className={'cp-note' + (c.asText && c.kind !== 'topic' ? ' tall' : '')} placeholder={t('对这张卡片的理解、疑问…')} onDone={(v) => v !== null && updateCard(c.id, { note: v })} />
      </div>

      {c.kind !== 'source' && (
        <div className="field">
          <span>{t('引文（整张卡片）')}</span>
          <CiteList key={'c' + c.id} card={c} list={[...(cites.get(c.id + '|') ?? []), ...hiddenRows]} maps={maps} />
        </div>
      )}

      {!(c.kind === 'source' && p) && (
        <div className="field">
          <span>{t('网址')}</span>
          <UrlField key={'u' + c.id} card={c} />
        </div>
      )}

      <div className="field">
        <span>{t('连线')}</span>
        {inc.map((l) => linkRow(l, 'in'))}
        {outg.map((l) => linkRow(l, 'out'))}
        <select value={target} onChange={async (e) => { if (e.target.value) await linkCards(c.id, e.target.value); setTarget(''); }}>
          <option value="">{t('＋ 连到另一张卡片…')}</option>
          {KINDS.map((k) => (
            <optgroup key={k} label={kindLabel(k)}>
              {others.filter((x) => x.kind === k).map((x) => <option key={x.id} value={x.id}>{x.title || t('（无标题）')}</option>)}
            </optgroup>
          ))}
        </select>
      </div>

      <div className="field">
        <span>{t('所在网络')}</span>
        <div className="muted small">{boards.length ? boards.join('、') : t('还没有放到任何白板上')}</div>
        {onBoard !== null && (
          <div className="row gap" style={{ marginTop: 4 }}>
            {onBoard ? <button onClick={onRemoveFromBoard}>{t('从当前白板移除')}</button> : <button className="primary" onClick={onPlace}>{t('放到当前白板')}</button>}
          </div>
        )}
      </div>

      <div className="row gap" style={{ marginTop: 10 }}>
        <div className="spacer" />
        <button
          className="danger"
          onClick={async () => {
            if (await confirmDialog(t('删除卡片'), t('删除「{name}」？它会从所有白板和数据集中删除，连线也一起删除。', { name: c.title || kindLabel(c.kind) }))) (await deleteCard(c.id), onSelect(null));
          }}
        >
          {t('删除卡片')}
        </button>
      </div>
    </div>
  );
}

/** a card's content for reading only (card networks in look-only mode): nothing here can be changed */
export function CardReader({ card: c, cards, links, paperMap, onSelect, onOpenPdf }: {
  card: Card;
  cards: Map<string, Card>;
  links: CardLink[];
  paperMap: Map<string, Paper>;
  onSelect: (id: string) => void;
  onOpenPdf: (paperId: string, page?: number) => void;
}) {
  const color = cardColor(c);
  const p = c.paperId ? paperMap.get(c.paperId) : undefined;
  const img = useLiveQuery(() => (c.asImage && c.image ? db.cardImages.get(c.image.id) : undefined), [c.asImage, c.image?.id]);
  const inc = links.filter((l) => l.to === c.id && cards.has(l.from) && !l.inside);
  const outg = links.filter((l) => l.from === c.id && cards.has(l.to));
  const cites = citesByPlace(links, cards);
  const maps = { cards, paperMap, onOpenPdf };
  const url = [c.url, p?.url, p?.doi ? 'https://doi.org/' + p.doi : ''].find((u) => u && /^https?:\/\//i.test(u));
  const pdfOf = (rowId: string) => (c.kind === 'source' ? c : inc.filter((l) => l.toRow === rowId).map((l) => cards.get(l.from)).find((x) => x?.paperId))?.paperId;
  const linkRow = (l: CardLink, other: string, sign: string) => (
    <div key={l.id} className={'cp-link ' + (cards.get(other)?.kind ?? '') + (l.tone === 'refutes' ? ' refutes' : '')}>
      <span className="cp-link-name" onClick={() => onSelect(other)}>{sign} {cards.get(other)?.title || kindLabel(cards.get(other)?.kind ?? '')}</span>
      {l.label && <span className="cp-link-label">{l.label}</span>}
    </div>
  );
  return (
    <div className="qv-panel-body cp cp-read">
      <div className="cr-kind" style={{ color }}>{kindLabel(c.kind)}</div>
      <h3>{c.title || t('（无标题）')}</h3>
      {p && (
        <div className="cp-paper">
          <b>{paperLabel(p)}</b> {p.title}
          {p.journal && <div className="muted small">{p.journal}</div>}
          {p.hasFile && <div className="row gap" style={{ marginTop: 6 }}><button className="primary" onClick={() => onOpenPdf(p.id)}>{t('阅读 PDF')}</button></div>}
        </div>
      )}
      {img && <img className="cr-img" src={img.data} alt="" />}
      {c.rows.some((r) => r.text) && (
        <ul className="cr-rows">
          {c.rows.filter((r) => r.text).map((r) => {
            const pid = r.page ? pdfOf(r.id) : undefined;
            return (
              <li key={r.id}>
                {r.text} {r.page ? pid && paperMap.get(pid)?.hasFile ? <button className="link-btn small" onClick={() => onOpenPdf(pid, r.page)}>p.{r.page}</button> : <span className="muted small">p.{r.page}</span> : null}
                {cites.has(c.id + '|' + r.id) && <CiteList card={c} list={cites.get(c.id + '|' + r.id)!} maps={maps} readOnly />}
              </li>
            );
          })}
        </ul>
      )}
      {c.note && <div className="cr-note"><RichText text={c.note} /></div>}
      {cites.has(c.id + '|') && (
        <div className="field">
          <span>{t('引文（整张卡片）')}</span>
          <CiteList card={c} list={cites.get(c.id + '|')!} maps={maps} readOnly />
        </div>
      )}
      {url && <a className="cr-url" href={url} target="_blank" rel="noreferrer"><Icon name="external" size={12} /> {url}</a>}
      {inc.length + outg.length > 0 && (
        <div className="field">
          <span>{t('连线')}</span>
          {inc.map((l) => linkRow(l, l.from, '←'))}
          {outg.map((l) => linkRow(l, l.to, '→'))}
        </div>
      )}
    </div>
  );
}
