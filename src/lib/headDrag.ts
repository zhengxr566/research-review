/** drag a column by its name or a row by its number (with a finger: hold it first, so that swiping still scrolls). Esc gives up */
export function headDrag(
  e: React.PointerEvent,
  o: {
    start: () => void;
    place: (x: number, y: number) => void;
    scroll: (x: number, y: number) => boolean; // scrolls near an edge; whether it did
    drop: () => void;
    off: () => void; // always at the end, before drop
  },
) {
  if (e.button !== 0) return;
  const x0 = e.clientX, y0 = e.clientY, touch = e.pointerType === 'touch', id = e.pointerId;
  let on = false, held = !touch, x = x0, y = y0;
  const start = () => ((on = true), o.start(), document.body.classList.add('col-moving'));
  const hold = touch ? window.setTimeout(() => ((held = true), start(), o.place(x, y)), 350) : 0;
  const roll = window.setInterval(() => on && o.scroll(x, y) && o.place(x, y), 30);
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    (x = ev.clientX), (y = ev.clientY);
    if (!on) {
      if (Math.hypot(x - x0, y - y0) < 6) return;
      if (!held) return end();
      start();
    }
    o.place(x, y);
  };
  const still = (ev: TouchEvent) => on && ev.preventDefault();
  const esc = (ev: KeyboardEvent) => ev.key === 'Escape' && on && (ev.preventDefault(), ev.stopPropagation(), end());
  const end = () => {
    clearTimeout(hold), clearInterval(roll);
    window.removeEventListener('pointermove', move), window.removeEventListener('pointerup', up), window.removeEventListener('pointercancel', end);
    window.removeEventListener('touchmove', still), window.removeEventListener('keydown', esc, true);
    document.body.classList.remove('col-moving');
    o.off();
  };
  const up = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    const go = on;
    end();
    if (go) o.drop();
  };
  window.addEventListener('pointermove', move), window.addEventListener('pointerup', up), window.addEventListener('pointercancel', end);
  window.addEventListener('touchmove', still, { passive: false }), window.addEventListener('keydown', esc, true);
};
