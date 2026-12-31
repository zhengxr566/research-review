import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Card, CardLink, MapFlow, QuestionNet } from '../db';
import { addFlow, deleteFlow, flowSign, MAP_COLORS, MAP_COLOR_NAMES, placeInRegion, regionName, setColorName, setRegionColor, updateFlow, type BaseMap, type Region } from '../lib/maps';
import { cardColor, kindLabel } from '../lib/cards';
import { askText, useMenu, type MenuItem } from '../store';
import { DT_CARD } from './GridBoard';
import { loadView, saveView } from '../lib/boardView';
import Icon from './Icon';
import { t } from '../i18n';

type Pt = { x: number; y: number };

/** the region outlines: drawn once, moved and zoomed as a whole */
const Shapes = memo(function Shapes({ map, fills, region }: { map: BaseMap; fills: Map<string, string>; region: string | null }) {
  const sel = map.regions.find((r) => r.id === region);
  return (
    <>
      {map.regions.map((r) => <path key={r.id} data-region={r.id} className="mb-region" d={r.d} fill={fills.get(r.id)} />)}
      {sel && <path className="mb-sel" d={sel.d} />}
    </>
  );
});

/** rough width of a text at 12px (CJK characters are square) */
const textW = (s: string, size = 12) => [...s].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e7f ? size : size * 0.56), 0);
const cut = (s: string, n: number) => (textW(s) > n * 12 ? [...s].slice(0, n).join('') + '…' : s);

/** a bowed line from a to b, stopping short of both points; n: how many lines the same two regions already have */
function bow(a: Pt, b: Pt, n = 0) {
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  const off = Math.min(90, len * 0.18) + n * 16;
  const c = { x: (a.x + b.x) / 2 + (dy / len) * off, y: (a.y + b.y) / 2 - (dx / len) * off };
  const toward = (p: Pt, d: number) => { const l = Math.hypot(c.x - p.x, c.y - p.y) || 1, m = Math.min(d, l / 3); return { x: p.x + ((c.x - p.x) / l) * m, y: p.y + ((c.y - p.y) / l) * m }; };
  const s = toward(a, 22), e = toward(b, 26); // clear of the names, so the arrow can be seen
  return { s, c, e, d: `M${s.x},${s.y}Q${c.x},${c.y} ${e.x},${e.y}`, mid: { x: (s.x + 2 * c.x + e.x) / 4, y: (s.y + 2 * c.y + e.y) / 4 } };
}
const head = (tip: Pt, from: Pt) => {
  const l = Math.hypot(tip.x - from.x, tip.y - from.y) || 1, ux = (tip.x - from.x) / l, uy = (tip.y - from.y) / l;
  return `M${tip.x + ux * 3},${tip.y + uy * 3}L${tip.x - ux * 7 - uy * 4.5},${tip.y - uy * 7 + ux * 4.5}L${tip.x - ux * 7 + uy * 4.5},${tip.y - uy * 7 - ux * 4.5}Z`;
};

/** A map network: regions of a base map that hold cards, carry a colour and are joined by lines */
export default function MapBoard({ net, map, cards, links, regionsOf, region, selected, focusNonce, linkFrom, onLinkFrom, onPickRegion, onPickCard, viewOnly }: {
  net: QuestionNet;
  map: BaseMap | null;
  cards: Map<string, Card>;
  links: CardLink[];
  regionsOf: Map<string, string[]>; // cards on this map → their regions
  region: string | null; // '' = the cards without a region
  selected: string | null;
  focusNonce: number;
  linkFrom: string | null;
  onLinkFrom: (id: string | null) => void;
  onPickRegion: (id: string | null) => void;
  onPickCard: (id: string, region: string) => void;
  viewOnly: boolean;
}) {
  const showMenu = useMenu((s) => s.show);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setViewState] = useState({ k: 0, x: 0, y: 0 });
  const viewRef = useRef(view);
  const setView = (v: typeof view) => ((viewRef.current = v), setViewState(v));
  const [drop, setDrop] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [cardLines, setCardLinesState] = useState(() => localStorage.getItem('rr.mapCardLines') !== '0');
  const setCardLines = (v: boolean) => (localStorage.setItem('rr.mapCardLines', v ? '1' : '0'), setCardLinesState(v));

  const byId = useMemo(() => new Map((map?.regions ?? []).map((r) => [r.id, r])), [map]);
  const cardsIn = useMemo(() => {
    const m = new Map<string, Card[]>();
    for (const [id, rs] of regionsOf) {
      const c = cards.get(id);
      if (c) for (const r of rs.length ? rs : ['']) m.set(r, [...(m.get(r) ?? []), c]);
    }
    return m;
  }, [regionsOf, cards]);
  const fills = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of byId.keys()) {
      const color = MAP_COLORS[net.regionColors?.[r] ?? ''], n = cardsIn.get(r)?.length ?? 0;
      // without a chosen colour, the more cards the darker
      m.set(r, color ?? (n ? `color-mix(in srgb, var(--accent) ${Math.min(45, 14 + n * 5)}%, #fff)` : '#f6f4ef'));
    }
    return m;
  }, [byId, cardsIn, net.regionColors]);

  // ---------- view ----------
  const fitK = map && size.w ? Math.min((size.w - 24) / map.width, (size.h - 24) / map.height) : 0;
  const limits = useRef({ min: 0.1, max: 10 });
  limits.current = { min: fitK * 0.7, max: Math.max(fitK * 24, 3) };
  const fit = () => map && fitK > 0 && setView({ k: fitK, x: (size.w - map.width * fitK) / 2, y: (size.h - map.height * fitK) / 2 });
  const zoomAt = useCallback((k: number, mx: number, my: number) => {
    const v = viewRef.current;
    k = Math.min(limits.current.max, Math.max(limits.current.min, k));
    setView({ k, x: mx - ((mx - v.x) / v.k) * k, y: my - ((my - v.y) / v.k) * k });
  }, []);
  useLayoutEffect(() => {
    const el = wrapRef.current!;
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const fitted = useRef(false);
  useLayoutEffect(() => {
    if (fitted.current || !(fitK > 0) || !map) return;
    fitted.current = true;
    // where the map was last looked at, unless no part of it would be in sight
    const v = loadView(net.id, size.w, size.h);
    if (v && v.k >= limits.current.min && v.k <= limits.current.max && v.x < size.w && v.y < size.h && v.x + map.width * v.k > 0 && v.y + map.height * v.k > 0) setView(v);
    else fit();
  }, [fitK]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (fitted.current) saveView(net.id, view, size.w, size.h);
  }, [view, size.w, size.h]); // eslint-disable-line react-hooks/exhaustive-deps
  /** bring a region into view when it is outside (and close enough to be seen when asked) */
  const reveal = (id: string, near = false) => {
    const r = byId.get(id), v = viewRef.current;
    if (!r || !v.k) return;
    const sx = r.x * v.k + v.x, sy = r.y * v.k + v.y;
    const k = near ? Math.min(limits.current.max, Math.max(v.k, 60 / Math.max(r.w, 1), fitK * 1.5)) : v.k;
    if (k === v.k && sx > 40 && sy > 40 && sx < size.w - 40 && sy < size.h - 40) return;
    setView({ k, x: size.w / 2 - r.x * k, y: size.h / 2 - r.y * k });
  };
  useEffect(() => {
    if (region) reveal(region);
  }, [region, focusNonce, size.w, size.h, map]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = wrapRef.current!;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('.mb-ui')) return;
      e.preventDefault();
      const r = el.getBoundingClientRect(), v = viewRef.current;
      // as on the whiteboard: wheel and pinch zoom at the pointer, two-finger scroll and Shift+wheel move
      const wheel = !e.shiftKey && e.deltaX === 0 && (e.deltaMode === 1 || Math.abs(e.deltaY) >= 40);
      if (e.ctrlKey || e.metaKey) zoomAt(v.k * Math.exp(-e.deltaY * 0.004), e.clientX - r.left, e.clientY - r.top);
      else if (wheel) zoomAt(v.k * Math.exp(-Math.sign(e.deltaY) * Math.min(Math.abs(e.deltaY * (e.deltaMode === 1 ? 33 : 1)), 120) * 0.0022), e.clientX - r.left, e.clientY - r.top);
      else setView({ ...v, x: v.x - (e.shiftKey ? e.deltaY : e.deltaX), y: v.y - (e.shiftKey ? 0 : e.deltaY) });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  // ---------- pointers: one moves the map, two zoom it, a tap picks what is under it ----------
  const tapRef = useRef<(target: Element, e: PointerEvent) => void>(() => {});
  tapRef.current = (target, e) => {
    const at = (k: string) => target.closest(`[data-${k}]`)?.getAttribute('data-' + k) ?? null;
    const card = at('card'), flow = at('flow'), r = at('region');
    if (linkFrom) {
      if (!r || r === linkFrom) return; // missed (the sea): keep waiting; Esc or the button cancels
      void addFlow(net.id, linkFrom, r);
      return onLinkFrom(null);
    }
    if (card && r) return onPickCard(card, r);
    if (flow) return void (!viewOnly && flowMenu(e, flow));
    onPickRegion(r);
  };
  useEffect(() => {
    const el = wrapRef.current!;
    const pts = new Map<number, Pt>();
    let start: { x: number; y: number; vx: number; vy: number; target: Element; slack: number } | null = null;
    let moved = false;
    let pinch: { d: number; wx: number; wy: number; k: number } | null = null;
    const two = () => {
      const [a, b] = [...pts.values()], r = el.getBoundingClientRect();
      return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top };
    };
    const grab = (p: Pt, target: Element, slack: number) => (start = { ...p, vx: viewRef.current.x, vy: viewRef.current.y, target, slack });
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || (e.target as Element).closest('.mb-ui')) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 1) {
        moved = false;
        grab({ x: e.clientX, y: e.clientY }, e.target as Element, e.pointerType === 'touch' ? 8 : 3);
      } else if (pts.size === 2) {
        const n = two(), v = viewRef.current;
        moved = true;
        pinch = { d: n.d, wx: (n.x - v.x) / v.k, wy: (n.y - v.y) / v.k, k: v.k };
      }
    };
    const move = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pts.size >= 2) {
        const n = two(), k = Math.min(limits.current.max, Math.max(limits.current.min, pinch.k * (n.d / pinch.d)));
        return setView({ k, x: n.x - pinch.wx * k, y: n.y - pinch.wy * k });
      }
      if (!start) return;
      const dx = e.clientX - start.x, dy = e.clientY - start.y;
      if (!moved && Math.abs(dx) + Math.abs(dy) <= start.slack) return;
      moved = true;
      setView({ ...viewRef.current, x: start.vx + dx, y: start.vy + dy });
    };
    const up = (e: PointerEvent) => {
      if (!pts.delete(e.pointerId)) return;
      if (pts.size === 1 && pinch) (pinch = null), grab([...pts.values()][0], el, 0); // the other finger goes on moving the map
      if (pts.size) return;
      pinch = null;
      if (start && !moved && e.type === 'pointerup') tapRef.current(start.target, e);
      start = null;
    };
    el.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => (el.removeEventListener('pointerdown', down), window.removeEventListener('pointermove', move), window.removeEventListener('pointerup', up), window.removeEventListener('pointercancel', up));
  }, []);
  useEffect(() => {
    if (!linkFrom) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onLinkFrom(null);
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [linkFrom]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- menus ----------
  const name = (id: string) => (byId.has(id) ? regionName(byId.get(id)!) : id);
  const flowMenu = (e: { clientX: number; clientY: number }, id: string) => {
    const f = net.flows?.[id];
    if (!f) return;
    const dir = (d: MapFlow['dir'], label: string): MenuItem => ({ label: (f.dir === d ? '✓ ' : '　 ') + label, onClick: () => void updateFlow(net.id, id, { dir: d }) });
    showMenu(e, [
      { label: t('连线文字…'), onClick: async () => { const r = await askText(`${name(f.from)} ${flowSign(f)} ${name(f.to)}`, f.label, t('例如：影响、比较、人口流动')); if (r !== null) void updateFlow(net.id, id, { label: r }); } },
      ...(f.label ? [{ label: t('去掉文字'), onClick: () => void updateFlow(net.id, id, { label: '' }) }] : []),
      { divider: true, label: '' },
      dir(undefined, t('单向箭头')),
      dir('both', t('双向箭头')),
      dir('none', t('没有箭头')),
      { divider: true, label: '' },
      { label: t('删除连线'), danger: true, onClick: () => void deleteFlow(net.id, id) },
    ]);
  };
  const regionMenu = (e: React.MouseEvent) => {
    const id = (e.target as Element).closest('[data-region]')?.getAttribute('data-region');
    e.preventDefault();
    if (!id || viewOnly) return;
    onPickRegion(id);
    showMenu(e, [
      { label: t('从这里画线到…'), onClick: () => onLinkFrom(id) },
      { divider: true, label: '' },
      ...Object.keys(MAP_COLORS).map((c) => ({ label: (net.regionColors?.[id] === c ? '✓ ' : '　 ') + (net.colorNames?.[c] || t(MAP_COLOR_NAMES[c])), onClick: () => void setRegionColor(net.id, id, c) })),
      { label: t('不指定颜色'), disabled: !net.regionColors?.[id], onClick: () => void setRegionColor(net.id, id) },
    ]);
  };

  // ---------- what is drawn over the outlines, in screen pixels ----------
  const at = (r: Region): Pt => ({ x: r.x * view.k + view.x, y: r.y * view.k + view.y });
  const inView = (p: Pt) => p.x > -60 && p.y > -30 && p.x < size.w + 60 && p.y < size.h + 30;
  const labels: { r: Region; p: Pt; name: string; n: number; titles: Card[] }[] = [];
  const dots: { r: Region; p: Pt; n: number }[] = [];
  if (map && view.k) {
    const boxes: { x0: number; y0: number; x1: number; y1: number }[] = [];
    const rank = (r: Region) => (r.id === region ? 1e6 : 0) + (cardsIn.has(r.id) || net.regionColors?.[r.id] ? 1e5 : 0) + r.w;
    for (const r of [...map.regions].sort((a, b) => rank(b) - rank(a))) {
      const p = at(r);
      if (!inView(p)) continue;
      const here = cardsIn.get(r.id) ?? [], n = here.length, sw = r.w * view.k, tiny = r.s * view.k < 4;
      const text = regionName(r), w = textW(text) + (n ? 20 : 0);
      const wanted = r.id === region || n > 0 || !!net.regionColors?.[r.id] || sw > w * 0.65; // names may reach a little over the border; overlapping ones are left out below
      const titles = n && sw > 130 ? here.slice(0, 3) : [];
      const tw = Math.max(w, ...titles.map((c) => textW(cut(c.title || kindLabel(c.kind), 12), 11) + 14));
      const box = { x0: p.x - tw / 2 - 3, x1: p.x + tw / 2 + 3, y0: p.y - 9 + (tiny ? 13 : 0), y1: p.y + 9 + titles.length * 16 + (tiny ? 13 : 0) };
      const free = wanted && boxes.every((b) => box.x1 < b.x0 || box.x0 > b.x1 || box.y1 < b.y0 || box.y0 > b.y1);
      if (free) (boxes.push(box), labels.push({ r, p: { x: p.x, y: p.y + (tiny ? 13 : 0) }, name: text, n, titles }));
      if (tiny || (wanted && !free && n)) dots.push({ r, p, n });
    }
  }
  const pairs = new Map<string, number>();
  const flows = Object.entries(net.flows ?? {})
    .sort((a, b) => a[1].at - b[1].at)
    .flatMap(([id, f]) => {
      const a = byId.get(f.from), b = byId.get(f.to);
      if (!a || !b) return [];
      const key = f.from + '>' + f.to, n = pairs.get(key) ?? 0;
      pairs.set(key, n + 1);
      return [{ id, f, b: bow(at(a), at(b), n) }];
    });
  // connections between cards of different regions, one faint line per pair of regions
  const between = useMemo(() => {
    const m = new Map<string, [string, string]>();
    for (const l of links)
      if (!l.inside) for (const a of regionsOf.get(l.from) ?? []) for (const b of regionsOf.get(l.to) ?? []) if (a !== b) m.set([a, b].sort().join('|'), [a, b]);
    return [...m.values()];
  }, [links, regionsOf]);

  const find = (q: string, loose: boolean) => {
    const s = q.trim().toLowerCase();
    const names = (r: Region) => [r.zh, r.ja, r.en].map((x) => x.toLowerCase());
    const hit = s && (map?.regions.find((r) => names(r).includes(s)) ?? (loose ? map?.regions.find((r) => names(r).some((x) => x.includes(s))) : undefined));
    if (!hit) return;
    setQuery('');
    if (linkFrom) {
      void addFlow(net.id, linkFrom, hit.id);
      onLinkFrom(null);
    } else onPickRegion(hit.id);
    reveal(hit.id, true);
  };
  const legend = Object.keys(MAP_COLORS).filter((c) => net.colorNames?.[c] || Object.values(net.regionColors ?? {}).includes(c));
  const loose = cardsIn.get('')?.length ?? 0;
  const target = (e: React.DragEvent) => (e.target as Element).closest('[data-region]')?.getAttribute('data-region') ?? null;

  return (
    <div
      ref={wrapRef}
      className={'gb mb' + (linkFrom ? ' linking' : '')}
      onContextMenu={regionMenu}
      onDragOver={(e) => !viewOnly && e.dataTransfer.types.includes(DT_CARD) && (e.preventDefault(), setDrop(target(e)))}
      onDragLeave={() => setDrop(null)}
      onDrop={async (e) => {
        const id = e.dataTransfer.getData(DT_CARD), r = target(e);
        setDrop(null);
        if (viewOnly || !id || !r) return;
        e.preventDefault();
        await placeInRegion(net.id, id, r);
        onPickCard(id, r);
      }}
    >
      {map && view.k > 0 ? (
        <svg className="mb-svg" width={size.w} height={size.h}>
          <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}><Shapes map={map} fills={fills} region={drop ?? region} /></g>
          {dots.map(({ r, p, n }) => (
            <g key={r.id} data-region={r.id} className={'mb-dot' + (n ? ' has' : '') + (r.id === region ? ' sel' : '')}>
              <title>{regionName(r)}</title>
              <circle cx={p.x} cy={p.y} r={n ? 10 : 7} fill="transparent" />
              <circle className="d" cx={p.x} cy={p.y} r={n ? 5 : 2} style={{ fill: fills.get(r.id) }} />
            </g>
          ))}
          {cardLines && between.map(([a, b]) => byId.has(a) && byId.has(b) && <path key={a + b} className="mb-between" d={bow(at(byId.get(a)!), at(byId.get(b)!), -0.5).d} />)}
          {flows.map(({ id, f, b }) => (
            <g key={id} data-flow={id} className="mb-flow">
              <path className="hit" d={b.d} />
              <path className="line" d={b.d} />
              {f.dir !== 'none' && <path className="tip" d={head(b.e, b.c)} />}
              {f.dir === 'both' && <path className="tip" d={head(b.s, b.c)} />}
            </g>
          ))}
          {labels.map(({ r, p, name, n, titles }) => (
            <g key={r.id} data-region={r.id} className={'mb-label' + (r.id === region ? ' sel' : '')}>
              <text x={p.x - (n ? 9 : 0)} y={p.y + 4}>{name}</text>
              {n > 0 && <>
                <circle cx={p.x + textW(name) / 2 + 3} cy={p.y} r={7.5} />
                <text className="n" x={p.x + textW(name) / 2 + 3} y={p.y + 3.5}>{n}</text>
              </>}
              {titles.map((c, i) => (
                <text key={c.id} data-card={c.id} className={'card' + (c.id === selected ? ' sel' : '')} x={p.x} y={p.y + 20 + i * 16} style={{ ['--tc' as string]: cardColor(c) }}>
                  {i === 2 && n > 3 ? t('…共 {n} 张', { n }) : cut(c.title || kindLabel(c.kind), 12)}
                </text>
              ))}
            </g>
          ))}
          {flows.map(({ id, f, b }) => f.label && Math.hypot(b.e.x - b.s.x, b.e.y - b.s.y) > textW(cut(f.label, 16)) * 0.8 && <text key={id} data-flow={id} className="mb-flowtext" x={b.mid.x} y={b.mid.y + 4}>{cut(f.label, 16)}</text>)}
        </svg>
      ) : (
        <div className="gb-empty">{t('正在载入地图…')}</div>
      )}

      <div className="mb-ui mb-find">
        <Icon name="search" size={13} />
        <input list="mb-regions" value={query} placeholder={t('查找区域…')} aria-label={t('查找区域…')} onChange={(e) => (setQuery(e.target.value), find(e.target.value, false))} onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && find(query, true)} />
        <datalist id="mb-regions">{map?.regions.map((r) => <option key={r.id} value={regionName(r)} />)}</datalist>
      </div>
      {(legend.length > 0 || loose > 0) && (
        <div className="mb-ui mb-legend">
          {legend.map((c) => (
            <button key={c} disabled={viewOnly} title={viewOnly ? undefined : t('点击说明这个颜色的含义')} onClick={async () => { const v = await askText(t('这个颜色表示什么？'), net.colorNames?.[c] ?? '', t('例如：已有研究 / 政策试点')); if (v !== null) void setColorName(net.id, c, v); }}>
              <i style={{ background: MAP_COLORS[c] }} /> {net.colorNames?.[c] || <span className="muted">{t(MAP_COLOR_NAMES[c])}{!viewOnly && t('（点击命名）')}</span>}
            </button>
          ))}
          {loose > 0 && <button onClick={() => onPickRegion('')}>{t('{n} 张卡片还没有放到区域', { n: loose })}</button>}
        </div>
      )}
      <div className="gb-zoom mb-ui">
        <button className="mini" onClick={() => zoomAt(view.k / 1.4, size.w / 2, size.h / 2)}>－</button>
        <span>{fitK ? Math.round((view.k / fitK) * 100) : 100}%</span>
        <button className="mini" onClick={() => zoomAt(view.k * 1.4, size.w / 2, size.h / 2)}>＋</button>
        <button className="mini" onClick={fit} title={t('显示全部')}>⤢</button>
        <button className={'mini' + (cardLines ? ' on' : '')} title={t('显示不同区域的卡片之间的连线（虚线）')} onClick={() => setCardLines(!cardLines)}><Icon name="network" size={14} /></button>
      </div>
      {linkFrom && (
        <div className="gb-place-hint mb-ui mb-hint">
          {t('点击「{name}」要连到的区域', { name: name(linkFrom) })} <button onClick={() => onLinkFrom(null)}>{t('取消')}</button>
        </div>
      )}
    </div>
  );
}
