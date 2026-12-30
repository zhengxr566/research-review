import { RichText } from './Rich';
import { useEffect, useState } from 'react';
import type { Card, CardKind, MapFlow, QuestionNet } from '../db';
import { cardColor, kindLabel, kinds } from '../lib/cards';
import { deleteFlow, flowSign, MAP_COLORS, MAP_COLOR_NAMES, placeInRegion, regionName, setRegionColor, takeFromRegion, updateFlow, type BaseMap } from '../lib/maps';
import Icon from './Icon';
import { t } from '../i18n';

function FlowLabel({ value, onSave }: { value: string; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return <input value={v} placeholder={t('例如：影响、比较、人口流动')} onChange={(e) => setV(e.target.value)} onBlur={() => v.trim() !== value && onSave(v.trim())} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && e.currentTarget.blur()} />;
}

/** one region of a map network: its cards, colour and lines, in the right-hand panel */
export default function RegionPanel({ net, map, region, cards, regionsOf, onPickCard, onNewCard, onLibrary, onDrawLine, onPickRegion, viewOnly }: {
  net: QuestionNet;
  map: BaseMap | null;
  region: string; // '' = the cards without a region
  cards: Map<string, Card>;
  regionsOf: Map<string, string[]>;
  onPickCard: (id: string) => void;
  onNewCard: (kind: CardKind) => void;
  onLibrary: () => void;
  onDrawLine: () => void;
  onPickRegion: (id: string) => void;
  viewOnly: boolean;
}) {
  const name = (id: string) => { const r = map?.regions.find((x) => x.id === id); return r ? regionName(r) : id; };
  const here = [...regionsOf].filter(([, rs]) => (region ? rs.includes(region) : !rs.length)).map(([id]) => cards.get(id)).filter((c): c is Card => !!c);
  const flows = Object.entries(net.flows ?? {}).filter(([, f]) => f.from === region || f.to === region).sort((a, b) => a[1].at - b[1].at);
  const color = net.regionColors?.[region];
  return (
    <div className={'qv-panel-body cp rp' + (viewOnly ? ' cp-read' : '')}>
      <h3>{region ? name(region) : t('未放到区域')}</h3>
      {!region && <div className="muted small">{t('点开卡片，在上方选择它所在的区域。')}</div>}
      {viewOnly && color && <div className="rp-meaning"><i style={{ background: MAP_COLORS[color] }} /> {net.colorNames?.[color] || t(MAP_COLOR_NAMES[color])}</div>}

      {region && !viewOnly && (
        <div className="field">
          <span>{t('颜色')}</span>
          <div className="rp-colors">
            {Object.entries(MAP_COLORS).map(([c, hex]) => {
              const label = net.colorNames?.[c] || t(MAP_COLOR_NAMES[c]);
              return <button key={c} className={color === c ? 'on' : ''} style={{ background: hex }} title={label} aria-label={label} onClick={() => setRegionColor(net.id, region, color === c ? undefined : c)} />;
            })}
          </div>
        </div>
      )}

      <div className="field">
        <span>{t('卡片')} {here.length || ''}</span>
        {here.map((c) => (
          <div key={c.id} className="rp-card" style={{ ['--tc' as string]: cardColor(c) }} onClick={() => onPickCard(c.id)}>
            <div className="rp-card-head">
              <b>{c.title || <i className="muted">{t('（无标题）')}</i>}</b>
              <span className="muted small">{kindLabel(c.kind)}</span>
              {!viewOnly && region && <button className="mini" title={t('从这个区域移除（卡片仍在数据集里）')} onClick={(e) => (e.stopPropagation(), void takeFromRegion(net.id, c.id, region))}><Icon name="x" size={12} /></button>}
            </div>
            {!c.asText && c.rows.slice(0, 3).map((r) => <div key={r.id} className="rp-line">· {r.text}</div>)}
            {(c.asText || !c.rows.length) && c.note && <div className="rp-line"><RichText text={c.note} /></div>}
          </div>
        ))}
        {!here.length && <div className="muted small">{t('这个区域还没有卡片')}</div>}
        {region && !viewOnly && (
          <div className="rp-add">
            {kinds().map((k) => <button key={k} onClick={() => onNewCard(k)}><Icon name="plus" size={12} /> {kindLabel(k)}</button>)}
            <button onClick={onLibrary}><Icon name="table" size={12} /> {t('从卡片库选…')}</button>
          </div>
        )}
      </div>

      {region && (!viewOnly || flows.length > 0) && (
        <div className="field">
          <span>{t('区域连线')} {flows.length || ''}</span>
          {flows.map(([id, f]) => {
            const other = f.from === region ? f.to : f.from;
            const sign = f.dir ? flowSign(f) : f.from === region ? '→' : '←';
            return (
              <div key={id} className="cp-link rp-flow">
                <span className="cp-link-name" onClick={() => onPickRegion(other)}>{sign} {name(other)}</span>
                {viewOnly ? f.label && <span className="cp-link-label">{f.label}</span> : (
                  <>
                    <FlowLabel value={f.label} onSave={(label) => updateFlow(net.id, id, { label })} />
                    <select value={f.dir ?? ''} aria-label={t('箭头')} onChange={(e) => updateFlow(net.id, id, { dir: (e.target.value || undefined) as MapFlow['dir'] })}>
                      <option value="">→</option>
                      <option value="both">↔</option>
                      <option value="none">—</option>
                    </select>
                    <button className="mini" title={t('删除连线')} onClick={() => deleteFlow(net.id, id)}><Icon name="x" size={12} /></button>
                  </>
                )}
              </div>
            );
          })}
          {!viewOnly && <button className="pq-add" onClick={onDrawLine}><Icon name="plus" size={13} /> {t('从这里画线到…')}</button>}
        </div>
      )}
    </div>
  );
}

/** above a card's details: the regions it belongs to */
export function CardRegions({ netId, map, cardId, regions, onOpen, viewOnly }: { netId: string; map: BaseMap; cardId: string; regions?: string[]; onOpen: (id: string) => void; viewOnly: boolean }) {
  const lang = document.documentElement.lang;
  const all = [...map.regions].sort((a, b) => regionName(a).localeCompare(regionName(b), lang));
  if (viewOnly && !regions?.length) return null;
  return (
    <div className="rp-regions">
      <span className="muted small">{t('所在区域')}</span>
      {(regions ?? []).map((id) => {
        const r = map.regions.find((x) => x.id === id);
        return (
          <span key={id} className="rp-chip">
            <a onClick={() => onOpen(id)}>{r ? regionName(r) : id}</a>
            {!viewOnly && <button className="mini" title={t('从这个区域移除（卡片仍在数据集里）')} onClick={() => takeFromRegion(netId, cardId, id)}><Icon name="x" size={10} /></button>}
          </span>
        );
      })}
      {!viewOnly && (
        <select value="" aria-label={t('＋ 区域')} onChange={(e) => e.target.value && placeInRegion(netId, cardId, e.target.value)}>
          <option value="">{t('＋ 区域')}</option>
          {all.filter((r) => !regions?.includes(r.id)).map((r) => <option key={r.id} value={r.id}>{regionName(r)}</option>)}
        </select>
      )}
    </div>
  );
}
