/** Where each card network was last looked at, on this device. The middle of the picture is kept, so that it is still in the middle when the window or a side panel has another width. */
export interface View { x: number; y: number; k: number }
interface Saved { k: number; cx: number; cy: number }

const K = 'rr.boardViews';
let all: Record<string, Saved> | null = null;
let timer = 0;
const read = () => {
  if (all) return all;
  try {
    all = JSON.parse(localStorage.getItem(K) || '{}') as Record<string, Saved>;
  } catch {
    all = {};
  }
  return all;
};
const write = () => {
  clearTimeout(timer), (timer = 0);
  // the networks looked at last come last; very old ones go
  localStorage.setItem(K, JSON.stringify(Object.fromEntries(Object.entries(read()).slice(-300))));
};
window.addEventListener('pagehide', () => timer && write());
document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && timer && write());

export function saveView(netId: string, v: View, w: number, h: number) {
  if (!w || !h || !v.k) return; // not on screen
  const m = read();
  delete m[netId];
  m[netId] = { k: v.k, cx: (w / 2 - v.x) / v.k, cy: (h / 2 - v.y) / v.k };
  if (!timer) timer = window.setTimeout(write, 400);
}
export function loadView(netId: string, w: number, h: number): View | null {
  const s = read()[netId];
  return s && s.k > 0 && [s.k, s.cx, s.cy].every(Number.isFinite) ? { k: s.k, x: w / 2 - s.cx * s.k, y: h / 2 - s.cy * s.k } : null;
}
