import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { HILITE, MARKS, parseRich, readRich, richHtml, type Mark } from '../lib/rich';
import { t } from '../i18n';

/** a note with its formatting, for reading */
export function RichText({ text }: { text: string }) {
  return (
    <>
      {parseRich(text).map((r, i) => {
        const cls = MARKS.filter((m) => r[m]).map((m) => 'rt-' + m).join(' ');
        return cls ? <span key={i} className={cls}>{r.text}</span> : r.text;
      })}
    </>
  );
}

const TOOLS: [Mark, string, string][] = [
  ['b', 'B', '粗体 (Ctrl+B)'],
  ['u', 'U', '下划线 (Ctrl+U)'],
  ['i', 'I', '斜体 (Ctrl+I)'],
  ['s', 'S', '删除线'],
  ['mark', 'A', '高亮'],
];
const CMD = { b: 'bold', i: 'italic', u: 'underline', s: 'strikeThrough' } as const;
const lit = () => {
  // highlighted when the selection starts inside a coloured part
  const n = getSelection()?.anchorNode;
  let el = n instanceof HTMLElement ? n : n?.parentElement;
  for (; el && !el.classList.contains('rich-edit'); el = el.parentElement) if (el.style.backgroundColor) return el.style.backgroundColor !== 'transparent';
  return false;
};

/** the formatting where the caret is */
export const marksHere = (): Partial<Record<Mark, boolean>> => {
  const q = (c: string) => document.queryCommandState(c);
  return { b: q('bold'), i: q('italic'), u: q('underline'), s: q('strikeThrough'), mark: lit() };
};
/** format what is selected in the focused editor (or what is typed next) */
export const applyMark = (m: Mark) => {
  document.execCommand('styleWithCSS', false, 'false');
  if (m === 'mark') document.execCommand('hiliteColor', false, lit() ? 'transparent' : HILITE);
  else document.execCommand(CMD[m]);
};
/** the buttons; pressing one leaves the caret where it is */
export const MarkBar = ({ on, className, disabled, onPick }: { on: Partial<Record<Mark, boolean>>; className?: string; disabled?: boolean; onPick: (m: Mark) => void }) => (
  <div className={'rich-bar ' + (className ?? '')} onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}>
    {TOOLS.map(([m, s, n]) => (
      <button key={m} type="button" tabIndex={-1} disabled={disabled} className={'rb-' + m + (on[m] ? ' on' : '')} title={t(n)} aria-label={t(n)} aria-pressed={!!on[m]} onClick={() => onPick(m)}><span>{s}</span></button>
    ))}
  </div>
);

/** a note being written: select words and press a button (or Ctrl+B / U / I). Saved when leaving it, like a plain field. */
export function RichEdit({ value, placeholder, className, autoFocus, floating, onDone }: {
  value: string;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
  floating?: boolean; // on a board card: the buttons stand outside the card, at the same size whatever the zoom
  onDone: (v: string | null) => void; // null: given up with Esc
}) {
  const ref = useRef<HTMLDivElement>(null);
  const start = useRef('');
  const gone = useRef(false);
  const [on, setOn] = useState<Partial<Record<Mark, boolean>>>({});
  const [below, setBelow] = useState(false);
  const [empty, setEmpty] = useState(!value);
  const load = () => {
    const el = ref.current!;
    el.innerHTML = richHtml(value);
    start.current = readRich(el);
    setEmpty(!el.textContent);
  };
  useLayoutEffect(() => {
    if (document.activeElement !== ref.current) load();
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = ref.current!;
    if (autoFocus) {
      el.focus({ preventScroll: true });
      const s = getSelection();
      s?.selectAllChildren(el), s?.collapseToEnd();
    }
    if (floating) {
      const card = el.closest('.gb-card'), board = el.closest('.gb');
      if (card && board) setBelow(card.getBoundingClientRect().top - board.getBoundingClientRect().top < 100);
    }
    const look = () => {
      if (document.activeElement !== el) return setOn((o) => (Object.values(o).some(Boolean) ? {} : o));
      setOn(marksHere());
    };
    document.addEventListener('selectionchange', look);
    return () => document.removeEventListener('selectionchange', look);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const apply = (m: Mark) => {
    const el = ref.current!;
    if (document.activeElement !== el) el.focus({ preventScroll: true });
    applyMark(m);
    setOn((o) => ({ ...o, [m]: m === 'mark' ? lit() : document.queryCommandState(CMD[m]) }));
  };
  const finish = (keep: boolean) => {
    if (gone.current) return;
    const v = readRich(ref.current!);
    if (!keep) load();
    if (floating) gone.current = true; // the board takes the editor away
    onDone(keep && v !== start.current ? v : null);
    if (keep) start.current = v;
  };
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <div className={'rich' + (floating ? ' floating' : '')} onPointerDown={stop} onDoubleClick={stop} onContextMenu={stop}>
      <MarkBar on={on} className={below ? 'below' : ''} onPick={apply} />
      <div
        ref={ref}
        className={'rich-edit ' + (className ?? '') + (empty ? ' empty' : '')}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        data-ph={placeholder}
        onInput={(e) => setEmpty(!e.currentTarget.textContent && !e.currentTarget.querySelector('br'))}
        onBlur={() => finish(true)}
        onPaste={(e) => {
          // words only: colours and sizes of other programs stay out (a picture still goes to the board)
          const v = e.clipboardData.getData('text/plain');
          if (!v) return;
          e.preventDefault(), e.stopPropagation();
          document.execCommand('insertText', false, v.replace(/\r\n?/g, '\n'));
        }}
        onDrop={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (!((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's')) e.stopPropagation(); // Ctrl+S still saves and syncs
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Escape') (finish(false), ref.current?.blur());
          else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) (e.preventDefault(), ref.current?.blur());
          else if (e.key === 'Enter') (e.preventDefault(), document.execCommand('insertLineBreak'));
          else if ((e.ctrlKey || e.metaKey) && !e.altKey && 'biu'.includes(e.key.toLowerCase())) (e.preventDefault(), apply(e.key.toLowerCase() as Mark));
        }}
      />
    </div>
  );
}
