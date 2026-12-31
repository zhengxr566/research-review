import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { create } from 'zustand';
import { db, type Collection, type Paper } from '../db';
import { authorShort } from '../lib/citation';
import { isPage, useStore } from '../store';
import Icon from './Icon';
import { t } from '../i18n';

/** Expanded folders, shared by every open reader tab and remembered between sessions */
const useExpanded = create<{ open: Record<string, boolean>; toggle: (id: string) => void }>((set) => ({
  open: JSON.parse(localStorage.getItem('rr.navOpen') || '{"__all":true}'),
  toggle: (id) =>
    set((s) => {
      const open = { ...s.open, [id]: !s.open[id] };
      localStorage.setItem('rr.navOpen', JSON.stringify(open));
      return { open };
    }),
}));

/** Folder-style library tree shown beside the PDF, to jump to another paper */
export default function ReaderNav({ currentId }: { currentId: string }) {
  const papers = useLiveQuery(() => db.papers.orderBy('addedAt').reverse().toArray(), []) ?? [];
  const collections = useLiveQuery(() => db.collections.toArray(), []) ?? [];
  const openPaper = useStore((s) => s.openPaper);
  const all = useStore((s) => s.tabs), tabs = all.filter((x) => !isPage(x));
  const { open, toggle } = useExpanded();
  const [q, setQ] = useState('');

  const paperRow = (p: Paper, depth: number) => (
    <div
      key={p.id}
      className={'nav-item nav-paper' + (p.id === currentId ? ' active' : '') + (p.hasFile ? '' : ' nofile')}
      style={{ paddingLeft: 12 + depth * 14 }}
      title={`${p.title}${p.hasFile ? '' : '\n' + t('（没有 PDF）')}`}
      onClick={() => p.hasFile && openPaper(p.id)}
    >
      <span className="ico">
        <Icon name={tabs.includes(p.id) ? 'fileText' : 'file'} size={13} />
      </span>
      <span className="lbl">
        <span className="np-meta">{authorShort(p)} {p.year ?? ''}</span> {p.title}
      </span>
    </div>
  );

  const folderRow = (id: string, label: string, icon: string, items: Paper[], depth: number, children?: JSX.Element[]) => {
    const isOpen = !!open[id];
    const hasCurrent = items.some((p) => p.id === currentId);
    return (
      <div key={id}>
        <div className={'nav-item' + (hasCurrent && !isOpen ? ' contains' : '')} style={{ paddingLeft: 12 + depth * 14 }} onClick={() => toggle(id)}>
          <span className="caret">
            <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={12} />
          </span>
          <span className="ico">
            <Icon name={isOpen && icon === 'folder' ? 'folderOpen' : icon} size={14} />
          </span>
          <span className="lbl">{label}</span>
          <span className="cnt">{items.length}</span>
        </div>
        {isOpen && (
          <>
            {children}
            {items.map((p) => paperRow(p, depth + 1))}
          </>
        )}
      </div>
    );
  };

  const renderCollections = (parentId: string | null, depth: number): JSX.Element[] =>
    collections
      .filter((c) => c.parentId === parentId)
      .sort((a, b) => a.order - b.order)
      .map((c: Collection) =>
        folderRow(
          c.id,
          c.name,
          'folder',
          papers.filter((p) => p.collectionIds.includes(c.id)),
          depth,
          renderCollections(c.id, depth + 1),
        ),
      );

  const query = q.trim().toLowerCase();
  const found = query
    ? papers.filter((p) => [p.title, p.authors.join(' '), String(p.year ?? ''), p.journal ?? '', p.tags.join(' ')].join(' ').toLowerCase().includes(query))
    : [];

  return (
    <div className="reader-nav">
      <div className="search-box nav-search">
        <Icon name="search" size={13} />
        <input className="search" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQ('')} placeholder={t('搜索文献…')} />
      </div>
      <div className="reader-nav-tree">
        {query ? (
          found.length ? found.map((p) => paperRow(p, 0)) : <div className="side-empty">{t('没有匹配的文献')}</div>
        ) : (
          <>
            {folderRow('__all', t('全部文献'), 'library', papers, 0)}
            {collections.length > 0 && <div className="nav-sec">{t('文献集')}</div>}
            {renderCollections(null, 0)}
            {folderRow('__uncat', t('未归类'), 'inbox', papers.filter((p) => !p.collectionIds.length), 0)}
          </>
        )}
      </div>
    </div>
  );
}
