import { RichText } from './Rich';
import { useEffect, useRef, useState } from 'react';
import Icon from './Icon';
import type { Card, CardLink, Paper } from '../db';
import { cardColor, kindLabel } from '../lib/cards';
import { useCardTypes } from '../lib/cardTypes';
import { DT_CARD } from './GridBoard';
import { t } from '../i18n';

/** The card dataset: every card as a row; drag a row onto the whiteboard to place it there */
export default function CardTable({
  rows,
  cards,
  links,
  paperMap,
  onBoard,
  boardNames,
  selected,
  onSelect,
  onPlace,
  placeLabel = t('放到白板'),
  offHint = t('不在当前白板上：拖到右边白板，或点「放到白板」'),
  onOpen,
  compact,
  grid,
}: {
  rows: Card[];
  cards: Map<string, Card>;
  links: CardLink[];
  paperMap: Map<string, Paper>;
  onBoard: Set<string> | null; // cards on the current board (null: no board shown)
  boardNames: Map<string, string[]>;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onPlace?: (id: string) => void;
  placeLabel?: string; // map networks: names the region instead of the whiteboard
  offHint?: string;
  onOpen?: (id: string) => void;
  compact?: boolean; // narrow pane beside the board: fewer columns
  grid?: boolean; // cards as tiles instead of table rows
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  useCardTypes((s) => s.types); // re-render when a type is renamed or recoloured
  useEffect(() => {
    wrapRef.current?.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  const name = (id: string) => {
    const c = cards.get(id);
    return c ? c.title || kindLabel(c.kind) : '';
  };
  const date = (ms: number) => new Date(ms).toLocaleDateString();

  if (grid)
    return (
      <div className="ct-wrap cg-wrap" ref={wrapRef} onClick={() => onSelect(null)}>
        <div className={'cg' + (compact ? ' compact' : '')}>
          {rows.map((c) => {
            const p = c.paperId ? paperMap.get(c.paperId) : undefined;
            const off = onBoard && !onBoard.has(c.id);
            const nLinks = links.filter((l) => !l.inside && (l.to === c.id && cards.has(l.from)) || (l.from === c.id && cards.has(l.to))).length;
            return (
              <div
                key={c.id}
                className={'cg-card k-' + c.kind + (selected === c.id ? ' sel' : '') + (off ? ' off' : '')}
                style={{ ['--tc' as string]: cardColor(c) }}
                draggable
                onDragStart={(e) => (e.dataTransfer.setData(DT_CARD, c.id), (e.dataTransfer.effectAllowed = 'copy'))}
                onClick={(e) => (e.stopPropagation(), onSelect(c.id))}
                onDoubleClick={() => onOpen?.(c.id)}
                title={off ? offHint : undefined}
              >
                <div className="cg-head">
                  <span className="cg-kind">{kindLabel(c.kind)}</span>
                  {nLinks > 0 && <span className="cg-links" title={t('连线')}>{t('{n} 条连线', { n: nLinks })}</span>}
                </div>
                <div className="cg-title">{c.title || <i className="muted">{t('（无标题）')}</i>}</div>
                {p && <div className="cg-paper">{p.title}</div>}
                {c.rows.length > 0 && (
                  <ul className="cg-rows">
                    {c.rows.slice(0, compact ? 2 : 3).map((r) => <li key={r.id}>{r.text}</li>)}
                    {c.rows.length > (compact ? 2 : 3) && <li className="muted">{t('…共 {n} 条', { n: c.rows.length })}</li>}
                  </ul>
                )}
                {!c.rows.length && c.note && <div className="cg-note"><RichText text={c.note} /></div>}
                <div className="cg-foot">
                  {!compact && <span>{(boardNames.get(c.id) ?? []).join('、')}</span>}
                  {off && onPlace && <button className="link-btn small" onClick={(e) => (e.stopPropagation(), onPlace(c.id))}>{placeLabel}</button>}
                  {!compact && <span className="cg-date">{date(c.updatedAt)}</span>}
                </div>
              </div>
            );
          })}
        </div>
        {!rows.length && <div className="muted pad" style={{ padding: 20 }}>{t('没有卡片')}</div>}
      </div>
    );

  return (
    <div className="ct-wrap" ref={wrapRef} onClick={() => onSelect(null)}>
      <table className={'ct' + (compact ? ' compact' : '')}>
        <thead>
          <tr>
            <th style={{ width: 62 }}>{t('类型')}</th>
            <th style={{ width: '30%' }}>{t('标题')}</th>
            <th>{t('条目')}</th>
            <th style={{ width: '16%' }}>{t('来自')}</th>
            <th style={{ width: '16%' }}>{t('指向')}</th>
            {!compact && <th style={{ width: 110 }}>{t('网络')}</th>}
            {!compact && <th style={{ width: 84 }}>{t('更新')}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => {
            const inc = links.filter((l) => l.to === c.id && cards.has(l.from));
            const outg = links.filter((l) => l.from === c.id && cards.has(l.to));
            const p = c.paperId ? paperMap.get(c.paperId) : undefined;
            const off = onBoard && !onBoard.has(c.id);
            return (
              <tr
                key={c.id}
                className={'ct-row' + (selected === c.id ? ' sel' : '') + (off ? ' off' : '')}
                draggable
                onDragStart={(e) => (e.dataTransfer.setData(DT_CARD, c.id), (e.dataTransfer.effectAllowed = 'copy'))}
                onClick={(e) => (e.stopPropagation(), onSelect(c.id))}
                onDoubleClick={() => onOpen?.(c.id)}
                title={off ? offHint : undefined}
              >
                <td><span className="ct-kind" style={{ ['--tc' as string]: cardColor(c) }}>{kindLabel(c.kind)}</span></td>
                <td className="ct-title">
                  <b>{c.title || <i className="muted">{t('（无标题）')}</i>}</b>
                  {p && <div className="muted small ct-sub">{p.title}</div>}
                  {off && onPlace && <button className="link-btn small" onClick={(e) => (e.stopPropagation(), onPlace(c.id))}>{placeLabel}</button>}
                </td>
                <td className="ct-rows">
                  {c.rows.slice(0, 3).map((r) => <div key={r.id}>· {r.text}</div>)}
                  {c.rows.length > 3 && <div className="muted small">{t('…共 {n} 条', { n: c.rows.length })}</div>}
                </td>
                <td className="ct-links">{inc.map((l) => <span key={l.id} className="ct-chip" style={{ ['--tc' as string]: cardColor(cards.get(l.from)) }} onClick={(e) => (e.stopPropagation(), onSelect(l.from))}>{name(l.from)}</span>)}</td>
                <td className="ct-links">{outg.map((l) => <span key={l.id} className="ct-chip" style={{ ['--tc' as string]: cardColor(cards.get(l.to)) }} onClick={(e) => (e.stopPropagation(), onSelect(l.to))}>{name(l.to)}</span>)}</td>
                {!compact && <td className="muted small">{(boardNames.get(c.id) ?? []).join('、')}</td>}
                {!compact && <td className="muted small">{date(c.updatedAt)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
      {!rows.length && <div className="muted pad" style={{ padding: 20 }}>{t('没有卡片')}</div>}
    </div>
  );
}

/** list / grid switch for a card list, remembered under the given key */
export function useCardLayout(key: string, initial: 'list' | 'grid' = 'list') {
  const [v, setV] = useState<'list' | 'grid'>(() => (localStorage.getItem(key) as 'list' | 'grid') || initial);
  const set = (x: 'list' | 'grid') => (localStorage.setItem(key, x), setV(x));
  return [v, set] as const;
}

export function LayoutSwitch({ value, onChange }: { value: 'list' | 'grid'; onChange: (v: 'list' | 'grid') => void }) {
  return (
    <span className="seg small cg-switch">
      <button className={value === 'list' ? 'on' : ''} title={t('列表视图')} aria-label={t('列表视图')} onClick={() => onChange('list')}><Icon name="list" size={14} /></button>
      <button className={value === 'grid' ? 'on' : ''} title={t('网格视图')} aria-label={t('网格视图')} onClick={() => onChange('grid')}><Icon name="grid" size={14} /></button>
    </span>
  );
}
