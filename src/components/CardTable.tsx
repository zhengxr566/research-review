import { useEffect, useRef } from 'react';
import type { Card, CardLink, Paper } from '../db';
import { kindLabel } from '../lib/cards';
import { typeOf, useCardTypes } from '../lib/cardTypes';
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
  onOpen,
  compact,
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
  onOpen?: (id: string) => void;
  compact?: boolean; // narrow pane beside the board: fewer columns
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  useCardTypes((s) => s.types); // re-render when a type is renamed or recoloured
  useEffect(() => {
    wrapRef.current?.querySelector('tr.sel')?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  const name = (id: string) => {
    const c = cards.get(id);
    return c ? c.title || kindLabel(c.kind) : '';
  };
  const date = (ms: number) => new Date(ms).toLocaleDateString();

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
                title={off ? t('不在当前白板上：拖到右边白板，或点「放到白板」') : undefined}
              >
                <td><span className="ct-kind" style={{ ['--tc' as string]: typeOf(c.kind).color }}>{kindLabel(c.kind)}</span></td>
                <td className="ct-title">
                  <b>{c.title || <i className="muted">{t('（无标题）')}</i>}</b>
                  {p && <div className="muted small ct-sub">{p.title}</div>}
                  {off && onPlace && <button className="link-btn small" onClick={(e) => (e.stopPropagation(), onPlace(c.id))}>{t('放到白板')}</button>}
                </td>
                <td className="ct-rows">
                  {c.rows.slice(0, 3).map((r) => <div key={r.id}>· {r.text}</div>)}
                  {c.rows.length > 3 && <div className="muted small">{t('…共 {n} 条', { n: c.rows.length })}</div>}
                </td>
                <td className="ct-links">{inc.map((l) => <span key={l.id} className="ct-chip" style={{ ['--tc' as string]: typeOf(cards.get(l.from)?.kind ?? '').color }} onClick={(e) => (e.stopPropagation(), onSelect(l.from))}>{name(l.from)}</span>)}</td>
                <td className="ct-links">{outg.map((l) => <span key={l.id} className="ct-chip" style={{ ['--tc' as string]: typeOf(cards.get(l.to)?.kind ?? '').color }} onClick={(e) => (e.stopPropagation(), onSelect(l.to))}>{name(l.to)}</span>)}</td>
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
