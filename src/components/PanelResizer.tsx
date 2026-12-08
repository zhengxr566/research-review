import { useLayoutEffect, useRef, useState } from 'react';
import { t } from '../i18n';

/**
 * A draggable edge placed inside a side panel: drag to change the panel's width,
 * double-click to restore the default. The width is remembered under `storageKey`.
 * `edge` is the side of the panel the handle sits on.
 */
export default function PanelResizer({ storageKey, edge, min = 220, max = 720 }: { storageKey: string; edge: 'left' | 'right'; min?: number; max?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);

  useLayoutEffect(() => {
    const w = Number(localStorage.getItem(storageKey));
    const panel = ref.current?.parentElement;
    if (panel && w) panel.style.width = Math.min(max, Math.max(min, w)) + 'px';
  }, [storageKey, min, max]);

  const onMouseDown = (e: React.MouseEvent) => {
    const panel = ref.current?.parentElement;
    if (!panel) return;
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = panel.getBoundingClientRect().width;
    setDragging(true);
    document.body.classList.add('col-resizing');
    const move = (ev: MouseEvent) => {
      const dx = ev.clientX - x0;
      const w = Math.min(max, Math.max(min, Math.round(edge === 'left' ? w0 - dx : w0 + dx)));
      panel.style.width = w + 'px';
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.classList.remove('col-resizing');
      setDragging(false);
      localStorage.setItem(storageKey, String(Math.round(panel.getBoundingClientRect().width)));
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const reset = () => {
    const panel = ref.current?.parentElement;
    if (!panel) return;
    panel.style.width = '';
    localStorage.removeItem(storageKey);
  };

  return <div ref={ref} className={'panel-resize ' + edge + (dragging ? ' on' : '')} title={t('拖动调整宽度，双击恢复')} onMouseDown={onMouseDown} onDoubleClick={reset} />;
}
