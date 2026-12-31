import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { joinName, readName, splitNames } from '../lib/names';
import { headDrag } from '../lib/headDrag';
import Icon from './Icon';

interface Row { id: number; fam: string; giv: string; dirty?: boolean }
let seq = 0;
const blank = (): Row => ({ id: ++seq, fam: '', giv: '' });
const isBlank = (r: Row) => !r.fam.trim() && !r.giv.trim();
const toRows = (names: string[]): Row[] => (names.length ? names.map((a) => ({ id: ++seq, ...readName(a) })) : [blank()]);

/**
 * The authors, one row each: family name (or an organisation) and given name. Enter adds the next author, the grip
 * changes the order, and a pasted list becomes one row per author. Names nobody touches stay as they are stored.
 * `live`: reports every keystroke (forms that are read when they are confirmed), otherwise when a row is left.
 */
export default function AuthorList({ value, onChange, live }: { value: string[]; onChange: (v: string[]) => void; live?: boolean }) {
  const [rows, setRows] = useState<Row[]>(() => toRows(value));
  const now = useRef(rows); // the rows as they are now, also between two events of one render
  const box = useRef<HTMLDivElement>(null);
  const focus = useRef<{ id: number; end?: boolean } | null>(null);
  const [drag, setDrag] = useState<{ id: number; to: number } | null>(null);

  // changes made elsewhere (DOI look-up, sync) replace the rows; what was sent from here comes back and is left alone
  const key = JSON.stringify(value);
  const sent = useRef<string[]>([key]);
  useEffect(() => {
    const at = sent.current.lastIndexOf(key);
    if (at >= 0) return void sent.current.splice(0, at);
    sent.current = [key];
    set(toRows(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const set = (next: Row[]) => ((now.current = next.length ? next : [blank()]), setRows(now.current));
  const send = () => {
    const list = now.current.map(joinName).filter(Boolean);
    const k = JSON.stringify(list);
    if (k === sent.current[sent.current.length - 1]) return;
    sent.current.push(k);
    onChange(list);
  };
  useLayoutEffect(() => {
    const f = focus.current;
    if (!f) return;
    focus.current = null;
    const row = box.current?.querySelector(`[data-row="${f.id}"]`);
    const el = row?.querySelectorAll('input')[f.end ? 1 : 0];
    el?.focus();
    row?.scrollIntoView({ block: 'nearest' });
  }, [rows]);

  const edit = (id: number, c: Partial<Row>) => {
    set(now.current.map((r) => (r.id === id ? { ...r, ...c, dirty: true } : r)));
    if (live) send();
  };
  /** a row is finished: "Smith, John" goes into both fields, several authors get a row each; gives the last row's id */
  const settle = (id: number): number => {
    const r = now.current.find((x) => x.id === id);
    if (!r?.dirty) return id;
    const made: Row[] = splitNames(joinName(r)).map((a, i) => ({ id: i ? ++seq : id, ...readName(a, true) }));
    if (!made.length) made.push({ id, fam: '', giv: '' });
    set(now.current.flatMap((x) => (x.id === id ? made : [x])));
    send();
    return made[made.length - 1].id;
  };
  const remove = (id: number) => (set(now.current.filter((r) => r.id !== id)), send());
  const addAfter = (id?: number) => {
    const list = now.current;
    const at = id === undefined ? list.length - 1 : list.findIndex((r) => r.id === id);
    const near = id === undefined ? list[at] : list[at + 1];
    const row = near && isBlank(near) ? near : blank();
    focus.current = { id: row.id };
    set(row === near ? [...list] : [...list.slice(0, at + 1), row, ...list.slice(at + 1)]);
  };
  const leave = (id: number) => {
    settle(id);
    // an empty row goes a little later: at once, the page would move under a click that is just happening
    setTimeout(() => {
      const r = now.current.find((x) => x.id === id);
      if (!r || !isBlank(r) || now.current.length < 2 || box.current?.querySelector(`[data-row="${id}"]`)?.contains(document.activeElement)) return;
      set(now.current.filter((x) => x.id !== id));
    }, 250);
  };
  const onKey = (e: React.KeyboardEvent, r: Row) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault(); // not the form's OK
      if (isBlank(r)) return void (e.target as HTMLElement).blur();
      addAfter(settle(r.id));
    } else if (e.key === 'Backspace' && isBlank(r) && now.current.length > 1) {
      e.preventDefault();
      const at = now.current.findIndex((x) => x.id === r.id);
      const to = now.current[at - 1] ?? now.current[at + 1];
      focus.current = { id: to.id, end: at > 0 && !!to.giv };
      remove(r.id);
    }
  };
  const onPaste = (e: React.ClipboardEvent, r: Row) => {
    const names = splitNames(e.clipboardData.getData('text/plain'));
    if (names.length < 2) return; // one name: ordinary paste, put in order when the row is left
    e.preventDefault();
    const made: Row[] = names.map((a) => ({ id: ++seq, ...readName(a, true) }));
    focus.current = { id: made[made.length - 1].id, end: true };
    set(now.current.flatMap((x) => (x.id !== r.id ? [x] : isBlank(x) ? made : [x, ...made])));
    send();
  };
  const grab = (e: React.PointerEvent, id: number) => {
    let to = -1;
    headDrag(e, {
      start: () => {},
      place: (_, y) => {
        const els = [...(box.current?.querySelectorAll('[data-row]') ?? [])];
        to = els.filter((el) => { const b = el.getBoundingClientRect(); return y > b.top + b.height / 2; }).length;
        setDrag({ id, to });
      },
      scroll: () => false,
      off: () => setDrag(null),
      drop: () => {
        const list = now.current, from = list.findIndex((r) => r.id === id);
        if (from < 0 || to < 0 || to === from || to === from + 1) return;
        const next = list.filter((r) => r.id !== id);
        next.splice(to > from ? to - 1 : to, 0, list[from]);
        set(next);
        send();
      },
    });
  };

  return (
    <div className="field">
      <span>{t('作者')}</span>
      <div className="authors" ref={box}>
        {rows.map((r, i) => (
          <div
            key={r.id}
            data-row={r.id}
            className={'author' + (!r.giv && /\s/.test(r.fam.trim()) ? ' whole' : '') + (drag?.id === r.id ? ' moving' : '') + (drag?.to === i ? ' before' : '') + (drag && drag.to === rows.length && i === rows.length - 1 ? ' after' : '')}
            onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && leave(r.id)}
          >
            <span className="author-grip" title={t('拖动调整作者顺序')} onPointerDown={(e) => rows.length > 1 && grab(e, r.id)}><Icon name="grip" size={13} /></span>
            <input value={r.fam} placeholder={t('姓 / 机构名')} aria-label={t('姓 / 机构名')} title={r.fam} onChange={(e) => edit(r.id, { fam: e.target.value })} onKeyDown={(e) => onKey(e, r)} onPaste={(e) => onPaste(e, r)} />
            <input value={r.giv} placeholder={t('名')} aria-label={t('名')} title={r.giv} onChange={(e) => edit(r.id, { giv: e.target.value })} onKeyDown={(e) => onKey(e, r)} onPaste={(e) => onPaste(e, r)} />
            <button type="button" className="author-x" tabIndex={-1} disabled={rows.length === 1 && isBlank(r)} onClick={() => remove(r.id)} title={t('删除这位作者')}><Icon name="x" size={12} /></button>
          </div>
        ))}
        <button type="button" className="author-add" onMouseDown={(e) => e.preventDefault()} onClick={() => addAfter()} title={t('按回车也可以添加下一位；粘贴一串作者会自动分成多行')}><Icon name="plus" size={12} /> {t('添加作者')}</button>
      </div>
    </div>
  );
}
