import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { db, type Sheet } from '../db';
import { copySheet, promptDeleteSheet, promptNewSheet, promptRenameSheet, swapSheets } from '../lib/sheets';
import { themeMenu, themeOf, useThemes } from '../lib/themes';
import { useMenu, useStore } from '../store';
import Icon from './Icon';
import { t } from '../i18n';

const FILLS = ['#fdeea0', '#fbdcc6', '#f8d0d3', '#e3d8f2', '#d0e1f6', '#cbe8ea', '#d3e9cd', '#e7e5df'];
const INKS = ['#a47c00', '#c2560f', '#c42f4b', '#7048a8', '#1c62b0', '#0b7f83', '#3d7d28', '#77756f'];

/** a button that opens a small set of colours */
export function ColorPick({ kind, value, disabled, onPick }: { kind: 'bg' | 'fg'; value?: string; disabled?: boolean; onPick: (c?: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: Event) => !(e instanceof KeyboardEvent ? e.key !== 'Escape' : ref.current?.contains(e.target as Node)) && setOpen(false);
    window.addEventListener('pointerdown', off, true), window.addEventListener('keydown', off, true);
    return () => (window.removeEventListener('pointerdown', off, true), window.removeEventListener('keydown', off, true));
  }, [open]);
  const name = kind === 'bg' ? t('格子底色') : t('文字颜色');
  return (
    <div className="sh-color" ref={ref}>
      <button type="button" disabled={disabled} title={name} aria-label={name} aria-expanded={open} onClick={() => setOpen(!open)}>
        {kind === 'bg' ? <Icon name="bucket" size={15} /> : <span className="ink">A</span>}
        <i style={{ background: value ?? (kind === 'bg' ? '#fff' : '#2b2a27') }} />
      </button>
      {open && (
        <div className="sh-colors">
          {(kind === 'bg' ? FILLS : INKS).map((c) => <button key={c} type="button" className={value === c ? 'on' : ''} style={{ background: c }} title={c} aria-label={c} onClick={() => (setOpen(false), onPick(c))} />)}
          <button type="button" className="none" onClick={() => (setOpen(false), onPick())}>{kind === 'bg' ? t('无底色') : t('默认颜色')}</button>
        </div>
      )}
    </div>
  );
}

/** the review tables of the same research theme along the bottom, to change between them */
export function SheetTabs({ id }: { id: string }) {
  const all = (useLiveQuery(() => db.sheets.toArray(), []) ?? []).sort((a, b) => a.order - b.order);
  const themes = useThemes(), own = all.find((x) => x.id === id)?.folderId, theme = themeOf(themes, own);
  const list = all.filter((x) => themeOf(themes, x.folderId) === theme);
  const showMenu = useMenu((s) => s.show);
  const setView = useStore((s) => s.setView);
  const open = (x: string) => setView({ kind: 'sheet', id: x });
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { box.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [id, list.length]);
  const menu = (e: React.MouseEvent, s: Sheet, i: number) =>
    showMenu(e, [
      { label: t('重命名'), onClick: () => promptRenameSheet(s) },
      { label: t('归入研究主题'), submenu: themeMenu('sheet', s.id, s.folderId, themes) },
      { label: t('复制这张表'), onClick: async () => open(await copySheet(s)) },
      { label: t('左移'), disabled: i === 0, onClick: () => swapSheets(list, i, i - 1) },
      { label: t('右移'), disabled: i === list.length - 1, onClick: () => swapSheets(list, i, i + 1) },
      { divider: true, label: '' },
      { label: t('删除整理表'), danger: true, onClick: () => promptDeleteSheet(s) },
    ]);
  return (
    <div className="sheet-tabs">
      <button className="mini" title={t('新建整理表')} aria-label={t('新建整理表')} onClick={async () => { const n = await promptNewSheet(theme?.id ?? null); if (n) open(n); }}><Icon name="plus" size={15} /></button>
      <div className="sheet-tablist" ref={box}>
        {list.map((s, i) => (
          <button key={s.id} className={s.id === id ? 'on' : ''} title={t('双击重命名')} onClick={() => s.id !== id && open(s.id)} onDoubleClick={() => promptRenameSheet(s)} onContextMenu={(e) => menu(e, s, i)}>
            <span>{s.name}</span>
            {s.id === id && <i title={t('更多')} onClick={(e) => (e.stopPropagation(), menu(e, s, i))}><Icon name="chevronDown" size={11} /></i>}
          </button>
        ))}
      </div>
    </div>
  );
}

const KEYS: [string, string][] = [
  ['Enter / F2', '编辑格子；写完按 Enter 到下一行'],
  ['Tab', '到右边一格；再按 Enter 回到开始的那一列'],
  ['Alt+Enter', '格子内换行'],
  ['Shift+方向键', '扩大选择范围'],
  ['Ctrl+方向键', '跳到有内容区域的边缘'],
  ['Home / End', '到这一行的开头 / 末尾'],
  ['Ctrl+Space', '选中整列'],
  ['Shift+Space', '选中整行'],
  ['Ctrl+D / Ctrl+R', '向下填充 / 向右填充'],
  ['Ctrl+Z / Ctrl+Y', '撤销 / 重做'],
  ['Ctrl+Shift+V', '只粘贴文字，不带格式'],
  ['Ctrl+B / U / I', '加粗 / 下划线 / 斜体'],
  ['Alt+Shift+5', '删除线'],
  ['Ctrl+\\', '清除格式'],
  ['Ctrl+F', '在表中搜索'],
];
export function KeyList({ onClose }: { onClose: () => void }) {
  return (
    <div className="modal-back" onMouseDown={onClose}>
      <div className="modal sheet-keys" onMouseDown={(e) => e.stopPropagation()}>
        <h3>{t('快捷键')}</h3>
        <dl>{KEYS.map(([k, d]) => [<dt key={k}>{t(k)}</dt>, <dd key={k + 'd'}>{t(d)}</dd>])}</dl>
        <p className="muted small">{t('拖动选区右下角的小方块可以填充；按住列名或行号拖动可以换位置；拖动列名右边或行号下边的线可以改宽度、高度，双击则自动适应内容。')}</p>
        <div className="row gap end"><button autoFocus className="primary" onClick={onClose} onKeyDown={(e) => e.key === 'Escape' && onClose()}>{t('关闭')}</button></div>
      </div>
    </div>
  );
}
