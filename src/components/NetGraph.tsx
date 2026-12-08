import { useEffect, useRef, useState } from 'react';

export interface GNode {
  id: string;
  kind: 'question' | 'paper';
  label: string;
  title?: string; // hover text
  weight?: number; // number of connections, for sizing
}
export interface GEdge {
  a: string;
  b: string;
  color: string;
  kind: 'sub' | 'link';
  dashed?: boolean;
}

interface P {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

const POS_KEY = 'rr.netPos';
function loadPos(): Record<string, { x: number; y: number }> {
  try {
    return JSON.parse(localStorage.getItem(POS_KEY) || '{}');
  } catch {
    return {};
  }
}

/**
 * Force-directed network in SVG: drag nodes, drag the background to pan, wheel to zoom.
 * Positions are remembered, so the network keeps its shape as it grows.
 */
export default function NetGraph({
  nodes,
  edges,
  selected,
  onSelect,
  onOpen,
  focusNonce,
}: {
  nodes: GNode[];
  edges: GEdge[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  onOpen: (id: string) => void;
  focusNonce: number;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const pos = useRef(new Map<string, P>());
  const [, setTick] = useState(0);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const alpha = useRef(1);
  const drag = useRef<{ id: string | null; sx: number; sy: number; vx: number; vy: number; moved: boolean } | null>(null);
  const fixed = useRef<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);

  // place new nodes (remembered position, or next to a neighbour)
  useEffect(() => {
    const saved = loadPos();
    const m = pos.current;
    for (const id of [...m.keys()]) if (!nodes.some((n) => n.id === id)) m.delete(id);
    let added = 0;
    for (const n of nodes) {
      if (m.has(n.id)) continue;
      const s = saved[n.id];
      if (s) {
        m.set(n.id, { x: s.x, y: s.y, vx: 0, vy: 0 });
        continue;
      }
      const nb = edges.map((e) => (e.a === n.id ? e.b : e.b === n.id ? e.a : null)).find((id) => id && m.has(id));
      const base = nb ? m.get(nb)! : { x: 0, y: 0 };
      const ang = Math.random() * Math.PI * 2;
      const r = nb ? 80 : 200 * Math.random();
      m.set(n.id, { x: base.x + Math.cos(ang) * r, y: base.y + Math.sin(ang) * r, vx: 0, vy: 0 });
      added++;
    }
    alpha.current = Math.max(alpha.current, added ? 1 : 0.3);
    setTick((t) => t + 1);
  }, [nodes, edges]);

  // simulation loop
  useEffect(() => {
    let raf = 0;
    let saveTimer = 0;
    const step = () => {
      const m = pos.current;
      if (alpha.current > 0.02 && m.size) {
        const ids = [...m.keys()];
        const a = alpha.current;
        const kindOf = new Map(nodes.map((n) => [n.id, n.kind]));
        // repulsion
        for (let i = 0; i < ids.length; i++) {
          const p = m.get(ids[i])!;
          for (let j = i + 1; j < ids.length; j++) {
            const q = m.get(ids[j])!;
            let dx = p.x - q.x,
              dy = p.y - q.y;
            let d2 = dx * dx + dy * dy;
            if (d2 < 1) (dx = Math.random() - 0.5), (dy = Math.random() - 0.5), (d2 = 1);
            const big = kindOf.get(ids[i]) === 'question' || kindOf.get(ids[j]) === 'question';
            const f = ((big ? 9000 : 3500) * a) / d2;
            const d = Math.sqrt(d2);
            p.vx += (dx / d) * f;
            p.vy += (dy / d) * f;
            q.vx -= (dx / d) * f;
            q.vy -= (dy / d) * f;
          }
        }
        // springs
        for (const e of edges) {
          const p = m.get(e.a),
            q = m.get(e.b);
          if (!p || !q) continue;
          const dx = q.x - p.x,
            dy = q.y - p.y;
          const d = Math.sqrt(dx * dx + dy * dy) || 1;
          const len = e.kind === 'sub' ? 190 : 110;
          const f = (d - len) * 0.04 * a;
          p.vx += (dx / d) * f;
          p.vy += (dy / d) * f;
          q.vx -= (dx / d) * f;
          q.vy -= (dy / d) * f;
        }
        // weak gravity, damping, integrate
        for (const id of ids) {
          const p = m.get(id)!;
          if (id === fixed.current) {
            p.vx = p.vy = 0;
            continue;
          }
          p.vx -= p.x * 0.002 * a;
          p.vy -= p.y * 0.002 * a;
          p.vx *= 0.6;
          p.vy *= 0.6;
          p.x += Math.max(-30, Math.min(30, p.vx));
          p.y += Math.max(-30, Math.min(30, p.vy));
        }
        // collisions: question boxes (190×52) must not overlap each other or sit on a paper
        for (let i = 0; i < ids.length; i++) {
          for (let j = i + 1; j < ids.length; j++) {
            const ki = kindOf.get(ids[i]),
              kj = kindOf.get(ids[j]);
            if (ki !== 'question' && kj !== 'question') continue;
            const both = ki === 'question' && kj === 'question';
            const w = both ? 205 : 115,
              h = both ? 66 : 46;
            const p = m.get(ids[i])!,
              q = m.get(ids[j])!;
            const dx = q.x - p.x,
              dy = q.y - p.y;
            const ox = w - Math.abs(dx),
              oy = h - Math.abs(dy);
            if (ox <= 0 || oy <= 0) continue;
            const pin = (id: string) => id === fixed.current;
            const share = pin(ids[i]) ? [0, 1] : pin(ids[j]) ? [1, 0] : [0.5, 0.5];
            if (ox / w < oy / h) {
              const s = (dx >= 0 ? 1 : -1) * ox;
              p.x -= s * share[0];
              q.x += s * share[1];
            } else {
              const s = (dy >= 0 ? 1 : -1) * oy;
              p.y -= s * share[0];
              q.y += s * share[1];
            }
          }
        }
        alpha.current *= 0.985;
        setTick((t) => t + 1);
        window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(() => {
          const out: Record<string, { x: number; y: number }> = { ...loadPos() };
          for (const [id, p] of pos.current) out[id] = { x: Math.round(p.x), y: Math.round(p.y) };
          localStorage.setItem(POS_KEY, JSON.stringify(out));
        }, 600);
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => (cancelAnimationFrame(raf), window.clearTimeout(saveTimer));
  }, [nodes, edges]);

  // fit / centre on the selected node
  const fit = (onlyId?: string | null) => {
    const svg = svgRef.current;
    if (!svg) return;
    const { width, height } = svg.getBoundingClientRect();
    const pts = onlyId && pos.current.get(onlyId) ? [pos.current.get(onlyId)!] : [...pos.current.values()];
    if (!pts.length) return;
    const xs = pts.map((p) => p.x),
      ys = pts.map((p) => p.y);
    const minX = Math.min(...xs) - 120,
      maxX = Math.max(...xs) + 120,
      minY = Math.min(...ys) - 80,
      maxY = Math.max(...ys) + 80;
    const k = onlyId ? Math.max(viewRef.current.k, 1) : Math.min(1.4, Math.max(0.25, Math.min(width / (maxX - minX), height / (maxY - minY))));
    setView({ k, x: width / 2 - ((minX + maxX) / 2) * k, y: height / 2 - ((minY + maxY) / 2) * k });
  };
  useEffect(() => {
    const t = window.setTimeout(() => fit(focusNonce ? selected : null), focusNonce ? 50 : 700);
    return () => window.clearTimeout(t);
  }, [focusNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // until the user pans or zooms, keep the whole network in view when the window is resized
  const userMoved = useRef(false);
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    let t = 0;
    const ro = new ResizeObserver(() => {
      window.clearTimeout(t);
      t = window.setTimeout(() => !userMoved.current && fit(null), 150);
    });
    ro.observe(svg);
    return () => (ro.disconnect(), window.clearTimeout(t));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const toWorld = (cx: number, cy: number) => {
    const r = svgRef.current!.getBoundingClientRect();
    const v = viewRef.current;
    return { x: (cx - r.left - v.x) / v.k, y: (cy - r.top - v.y) / v.k };
  };

  const onWheel = (e: React.WheelEvent) => {
    userMoved.current = true;
    const r = svgRef.current!.getBoundingClientRect();
    const v = viewRef.current;
    const k = Math.min(3, Math.max(0.15, v.k * Math.exp(-e.deltaY * 0.0015)));
    const mx = e.clientX - r.left,
      my = e.clientY - r.top;
    setView({ k, x: mx - ((mx - v.x) / v.k) * k, y: my - ((my - v.y) / v.k) * k });
  };

  const onDown = (e: React.MouseEvent, id: string | null) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    drag.current = { id, sx: e.clientX, sy: e.clientY, vx: viewRef.current.x, vy: viewRef.current.y, moved: false };
    if (id) fixed.current = id;
    const move = (ev: MouseEvent) => {
      const d = drag.current!;
      if (Math.abs(ev.clientX - d.sx) + Math.abs(ev.clientY - d.sy) > 3) d.moved = true;
      if (d.id) {
        const p = pos.current.get(d.id);
        if (p) {
          const w = toWorld(ev.clientX, ev.clientY);
          p.x = w.x;
          p.y = w.y;
          alpha.current = Math.max(alpha.current, 0.25);
          setTick((t) => t + 1);
        }
      } else {
        userMoved.current = true;
        setView((v) => ({ ...v, x: d.vx + ev.clientX - d.sx, y: d.vy + ev.clientY - d.sy }));
      }
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      const d = drag.current!;
      fixed.current = null;
      if (!d.moved) onSelect(d.id);
      drag.current = null;
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  // neighbours of the selected / hovered node are highlighted, the rest dimmed
  const focus = hover ?? selected;
  const near = new Set<string>();
  if (focus) {
    near.add(focus);
    for (const e of edges) {
      if (e.a === focus) near.add(e.b);
      if (e.b === focus) near.add(e.a);
    }
  }
  const dim = (id: string) => (focus && !near.has(id) ? 0.25 : 1);

  return (
    <div className="net-wrap">
      <svg ref={svgRef} className="net-svg" onWheel={onWheel} onMouseDown={(e) => onDown(e, null)}>
        <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
          {edges.map((e, i) => {
            const p = pos.current.get(e.a),
              q = pos.current.get(e.b);
            if (!p || !q) return null;
            const on = !focus || (near.has(e.a) && near.has(e.b) && (e.a === focus || e.b === focus));
            return (
              <line
                key={i}
                x1={p.x}
                y1={p.y}
                x2={q.x}
                y2={q.y}
                stroke={e.color}
                strokeWidth={e.kind === 'sub' ? 2.5 : 1.6}
                strokeDasharray={e.dashed ? '5 4' : undefined}
                opacity={on ? 0.85 : 0.12}
              />
            );
          })}
          {nodes.map((n) => {
            const p = pos.current.get(n.id);
            if (!p) return null;
            const sel = selected === n.id;
            if (n.kind === 'question') {
              const w = 190;
              return (
                <g
                  key={n.id}
                  transform={`translate(${p.x - w / 2},${p.y - 26})`}
                  opacity={dim(n.id)}
                  className="net-node"
                  onMouseDown={(e) => onDown(e, n.id)}
                  onDoubleClick={() => onOpen(n.id)}
                  onMouseEnter={() => setHover(n.id)}
                  onMouseLeave={() => setHover(null)}
                >
                  <title>{n.title ?? n.label}</title>
                  <foreignObject width={w} height={52}>
                    <div className={'net-q' + (sel ? ' sel' : '')}>{n.label}</div>
                  </foreignObject>
                </g>
              );
            }
            const r = 6 + Math.min(5, (n.weight ?? 1) - 1) * 1.2;
            return (
              <g
                key={n.id}
                transform={`translate(${p.x},${p.y})`}
                opacity={dim(n.id)}
                className="net-node"
                onMouseDown={(e) => onDown(e, n.id)}
                onDoubleClick={() => onOpen(n.id)}
                onMouseEnter={() => setHover(n.id)}
                onMouseLeave={() => setHover(null)}
              >
                <title>{n.title ?? n.label}</title>
                <circle r={r} className={'net-p' + (sel ? ' sel' : '')} />
                <text y={r + 13} textAnchor="middle" className="net-plabel">{n.label}</text>
              </g>
            );
          })}
        </g>
      </svg>
      <div className="net-zoom">
        <button className="mini" title="+" onClick={() => setView((v) => ({ ...v, k: Math.min(3, v.k * 1.2) }))}>＋</button>
        <button className="mini" title="−" onClick={() => setView((v) => ({ ...v, k: Math.max(0.15, v.k / 1.2) }))}>－</button>
        <button className="mini" onClick={() => ((userMoved.current = false), fit(null))} title="fit">⤢</button>
      </div>
    </div>
  );
}
