import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { db } from './db';
import { downloadBlob, exportBackup, importBackup, renewKeys } from './lib/actions';
import { flush, isDesktop, isWeb, libraryFolder, onSaveError, syncNow, unsyncedCount } from './lib/storage';
import { getGhConfig, useSync } from './lib/github';
import AuthorList from './components/AuthorList';
import SyncSettings from './components/SyncSettings';
import StorageDialog, { fmtBytes } from './components/StorageDialog';
import { authorShort } from './lib/citation';
import { confirmDialog, useDialog, useMenu, isPage, pageOf, useStore, type DialogReq, type MenuItem } from './store';
import LibraryView from './components/LibraryView';
import Reader from './components/Reader';
import Sidebar from './components/Sidebar';
import SheetView from './components/SheetView';
import TopicView from './components/TopicView';
import RecommendView from './components/RecommendView';
import CardView from './components/CardView';
import { migrateQuestions } from './lib/cards';
import { addSampleOnFirstStart } from './lib/sampleNet';
import Tour, { startTour } from './components/Tour';
import { ensureTypes, startCardTypes } from './lib/cardTypes';
import Icon from './components/Icon';
import PanelResizer from './components/PanelResizer';
import { t, useLang } from './i18n';

const reqIds = new WeakMap<DialogReq, number>();
let reqSeq = 0;
function Dialog() {
  const req = useDialog((s) => s.req);
  const close = useDialog((s) => s.close);
  if (!req) return null;
  if (!reqIds.has(req)) reqIds.set(req, ++reqSeq);
  return <DialogInner key={reqIds.get(req)} req={req} close={close} />;
}

function DialogInner({ req, close }: { req: DialogReq; close: () => void }) {
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries((req.fields ?? []).map((f) => [f.key, f.value ?? ''])));
  const done = (ok: boolean) => {
    close();
    req.resolve(ok ? vals : null);
  };
  return (
    <div className="modal-back" onMouseDown={() => done(false)}>
      <form
        className="modal"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => (e.preventDefault(), done(true))}
        onKeyDown={(e) => e.key === 'Escape' && done(false)}
      >
        <h3>{req.title}</h3>
        {req.message && <p>{req.message}</p>}
        {req.fields?.map((f, i) => f.type === 'authors' ? (
          <AuthorList key={f.key} live value={(vals[f.key] ?? '').split('\n').filter(Boolean)} onChange={(v) => setVals((o) => ({ ...o, [f.key]: v.join('\n') }))} />
        ) : (
          <label key={f.key} className="field">
            {f.label && <span>{f.label}</span>}
            {f.type === 'textarea' ? (
              <textarea
                autoFocus={i === 0}
                rows={4}
                value={vals[f.key] ?? ''}
                onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })}
                onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && (e.preventDefault(), done(true))}
              />
            ) : f.type === 'select' ? (
              <select value={vals[f.key] ?? ''} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })}>
                {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            ) : (
              <input autoFocus={i === 0} placeholder={f.placeholder} value={vals[f.key] ?? ''} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} />
            )}
          </label>
        ))}
        <div className="row gap end">
          <button type="button" onClick={() => done(false)}>{t('取消')}</button>
          <button type="submit" className={req.danger ? 'danger-solid' : 'primary'} autoFocus={!req.fields?.length}>{req.okText ?? t('确定')}</button>
        </div>
      </form>
    </div>
  );
}

/** `beside`: a submenu stands next to this menu, never over it: on the right, or on the left where the right has no room */
function MenuList({ items, x, y, beside }: { items: MenuItem[]; x: number; y: number; beside?: { left: number; right: number } }) {
  const hide = useMenu((s) => s.hide);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [sub, setSub] = useState<{ i: number; y: number; left: number; right: number } | null>(null);
  const wait = useRef(0);
  useEffect(() => () => clearTimeout(wait.current), []);
  const open = (i: number, now = false) => {
    clearTimeout(wait.current);
    const go = () => {
      const it = ref.current?.children[i], m = ref.current?.getBoundingClientRect();
      setSub((s) => (s?.i === i ? s : it && m && items[i].submenu ? { i, y: it.getBoundingClientRect().top - 6, left: m.left, right: m.right } : null));
    };
    // the way to an open submenu may lead across other entries: it does not close at once
    if (now || !sub || sub.i === i) go();
    else wait.current = window.setTimeout(go, 220);
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    let left = Math.min(x, window.innerWidth - r.width - 6);
    if (beside) {
      const roomR = window.innerWidth - beside.right - 6, roomL = beside.left - 6;
      left = roomR >= r.width - 3 || roomR >= roomL ? Math.min(beside.right - 3, window.innerWidth - r.width - 6) : beside.left - r.width + 3;
    }
    setPos({ x: Math.max(6, left), y: Math.max(6, Math.min(y, window.innerHeight - r.height - 6)) });
  }, [x, y, beside?.left, beside?.right]);
  return (
    <div className="ctx-menu" ref={ref} style={{ left: pos.x, top: pos.y }} onMouseDown={(e) => e.stopPropagation()}>
      {items.map((it, i) =>
        it.divider ? (
          <div key={i} className="ctx-div" />
        ) : (
          <div
            key={i}
            className={'ctx-item' + (it.danger ? ' danger' : '') + (it.disabled ? ' disabled' : '')}
            onMouseEnter={() => open(i)}
            onClick={() => {
              if (it.submenu) return open(i, true); // a finger has no hover
              if (it.disabled) return;
              hide();
              it.onClick?.();
            }}
          >
            <span>{it.swatch && <i className="ctx-dot" style={{ background: it.swatch }} />}{it.label}</span>
            {it.submenu && <span className="arrow"><Icon name="chevronRight" size={13} /></span>}
            {it.submenu && sub?.i === i && (
              <div className="ctx-sub">
                <MenuList items={it.submenu} x={sub.right} y={sub.y} beside={sub} />
              </div>
            )}
          </div>
        ),
      )}
    </div>
  );
}

function ContextMenu() {
  const menu = useMenu((s) => s.menu);
  const hide = useMenu((s) => s.hide);
  useEffect(() => {
    if (!menu) return;
    const h = () => hide();
    window.addEventListener('mousedown', h);
    window.addEventListener('blur', h);
    return () => (window.removeEventListener('mousedown', h), window.removeEventListener('blur', h));
  }, [menu, hide]);
  if (!menu) return null;
  return <MenuList items={menu.items} x={menu.x} y={menu.y} />;
}

const UI_SIZES: [number, string][] = [
  [0.9, '小'],
  [1, '标准'],
  [1.12, '大'],
  [1.25, '特大'],
];
const applyUi = (v: number) => document.documentElement.style.setProperty('--ui', String(v));
applyUi(Number(localStorage.getItem('rr.ui')) || 1);

export default function App() {
  const { view, home, qNet, tabs, activeTab, setActiveTab, closeTab, status, setStatus, wide } = useStore();
  const papersOpen = tabs.filter((x) => !isPage(x));
  const page = pageOf(view, qNet), front = activeTab === 'main' ? page ?? 'main' : activeTab;
  /** names of the pages that can have a tab */
  const pages = useLiveQuery(async () => {
    const [nets, sheets, topics] = await Promise.all([db.questionNets.toArray(), db.sheets.toArray(), db.topics.toArray()]);
    return new Map([...nets.map((x) => ['net:' + x.id, x.name] as const), ...sheets.map((x) => ['sheet:' + x.id, x.name] as const), ...topics.map((x) => ['topic:' + x.id, x.name] as const)]);
  }, []);
  useEffect(() => {
    if (!pages) return;
    const nets = [...pages.keys()].filter((k) => k.startsWith('net:'));
    if (page?.startsWith('net:') && !pages.has(page) && nets.length) useStore.getState().setQNet(nets[0].slice(4)); // the network remembered is gone: the board shows the first one
    for (const x of tabs) if (isPage(x) && !pages.has(x) && (nets.length || !x.startsWith('net:'))) closeTab(x); // deleted, here or on another device
  }, [pages, page, tabs]); // eslint-disable-line react-hooks/exhaustive-deps
  const tabStrip = useRef<HTMLDivElement>(null);
  useEffect(() => { tabStrip.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [front, tabs.length]);
  const showMenu = useMenu((s) => s.show);
  const { lang, setLang } = useLang();
  const [ui, setUi] = useState(() => Number(localStorage.getItem('rr.ui')) || 1);
  const pickUi = (v: number) => (localStorage.setItem('rr.ui', String(v)), applyUi(v), setUi(v));
  // narrow screens: the left sidebar is a drawer over the content instead of taking width
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width: 900px)').matches);
  // open on every start (an iPad held upright too); on a phone it would cover the page, so there it starts closed
  const [drawer, setDrawer] = useState(() => matchMedia('(min-width: 561px) and (max-width: 900px)').matches);
  useEffect(() => {
    const mq = matchMedia('(max-width: 900px)');
    const h = () => (setNarrow(mq.matches), setDrawer(false));
    mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, []);
  const drawerView = useRef(view);
  useEffect(() => {
    if (drawerView.current === view) return; // not on the start itself
    drawerView.current = view;
    setDrawer(false);
  }, [view]);
  const sideHidden = narrow ? !drawer : wide;
  const tabPapers = useLiveQuery(() => db.papers.where('id').anyOf(papersOpen).toArray(), [tabs.join()]) ?? [];
  const backupInput = useRef<HTMLInputElement>(null);
  const [libDir, setLibDir] = useState('');
  // research questions are now cards: convert once (also picks up questions synced from a device not yet updated)
  useEffect(() => {
    startCardTypes();
    migrateQuestions()
      .then(() => ensureTypes())
      .then(() => addSampleOnFirstStart())
      .then((net) => {
        if (!net) return;
        useStore.getState().setQNet(net);
        if (!localStorage.getItem('rr.tourDone')) startTour(); // a first start: show the beginner's tour
      })
      .catch((e) => console.error('card migration', e));
  }, []);
  const sync = useSync();
  // citation keys from before they followed author and year: once per start, with the newest data where there is a sync
  const keysDone = useRef(false);
  useEffect(() => {
    if (keysDone.current || (getGhConfig() && sync.state !== 'ok')) return;
    keysDone.current = true;
    renewKeys()
      .then((n) => {
        if (!n) return;
        setStatus(t('已按作者和年份更新 {n} 个引用键', { n }));
        setTimeout(() => setStatus(''), 6000);
      })
      .catch((e) => console.error('citation keys', e));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sync.state]);
  const [showSync, setShowSync] = useState(false);
  const [showStorage, setShowStorage] = useState(false);
  // a PDF too large for GitHub was added: it stays on this device only
  useEffect(() => {
    const h = (e: Event) => {
      const { size } = (e as CustomEvent<{ size: number }>).detail;
      confirmDialog(t('PDF 太大，无法同步'), t('这个 PDF 有 {s}，超过了 GitHub 单个文件 100 MB 的上限。它只保存在这台设备上，其他设备看不到 PDF（文献信息和批注照常同步）。可以先压缩 PDF 再重新附加。', { s: fmtBytes(size) }), t('知道了'));
    };
    window.addEventListener('rr-pdf-too-big', h);
    return () => window.removeEventListener('rr-pdf-too-big', h);
  }, []);
  const ghRepo = sync.state === 'off' ? '' : getGhConfig()?.repo ?? '';
  const syncLabel = { off: t('设置同步'), syncing: t('同步中…'), ok: t('已同步'), offline: t('离线'), error: t('同步出错') }[ghRepo ? sync.state : 'off'];
  useEffect(() => {
    libraryFolder.info()?.then((i) => setLibDir(i.dir));
    onSaveError((msg) => setStatus(t('保存到文献库文件夹失败：') + msg));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Ctrl/⌘+S: finish the field being edited, save, and sync with GitHub now (instead of the browser's "save page")
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 's') return;
      e.preventDefault();
      const el = document.activeElement as HTMLElement | null;
      if (el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable)) {
        el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); // fields save when they lose focus; the cursor stays where it is
      }
      setTimeout(async () => {
        await flush();
        if (!getGhConfig() || useSync.getState().state === 'off') {
          setStatus(isDesktop ? t('已保存到文献库文件夹') : t('已保存在本机（没有设置 GitHub 同步）'));
        } else {
          setStatus(t('同步中…'));
          await syncNow();
          const st = useSync.getState();
          setStatus(st.state === 'ok' ? t('已同步') : st.state === 'offline' ? t('离线：联网后会自动同步') : t('同步出错') + (st.msg ? '：' + st.msg.slice(0, 80) : ''));
        }
        setTimeout(() => setStatus(''), 2500);
      }, 50);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // close tabs for deleted papers
  useEffect(() => {
    if (!tabPapers) return;
    const ids = new Set(tabPapers.map((p) => p.id));
    papersOpen.forEach((t) => {
      db.papers.get(t).then((p) => {
        if (!p && !ids.has(t)) closeTab(t);
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabPapers]);

  const mainLabel = home.kind === 'recommend' ? t('推荐文献') : home.kind === 'questions' ? t('卡片数据集') : t('文献库');
  const tabMenu = (e: React.MouseEvent, id: string) =>
    showMenu(e, [
      { label: t('关闭'), onClick: () => closeTab(id) },
      { label: t('关闭其他标签'), disabled: tabs.length < 2, onClick: () => (setActiveTab(id), tabs.filter((x) => x !== id).forEach(closeTab)) },
      { label: t('关闭全部标签'), onClick: () => (setActiveTab('main'), tabs.forEach(closeTab)) },
    ]);

  return (
    <div className="app">
      <header className="topbar">
        <button
          className={'mini side-toggle' + (sideHidden ? '' : ' on')}
          title={sideHidden ? t('展开左侧栏') : t('收起左侧栏')}
          aria-label={sideHidden ? t('展开左侧栏') : t('收起左侧栏')}
          onClick={() => (narrow ? setDrawer(!drawer) : useStore.getState().setWide(!wide))}
        >
          <Icon name="menu" size={18} />
        </button>
        <div className="brand"><img className="brand-mark" src={import.meta.env.BASE_URL + 'icon.svg?v=2'} alt="" />ResearchReview</div>
        <div className="tabs" ref={tabStrip}>
          <div className={'tab' + (front === 'main' ? ' on' : '')} onClick={() => setActiveTab('main')}>
            <Icon name={home.kind === 'recommend' ? 'sparkle' : home.kind === 'questions' ? 'table' : 'library'} size={14} /> {mainLabel}
          </div>
          {tabs.map((id) => {
            const p = tabPapers.find((x) => x.id === id), own = isPage(id);
            const name = own ? pages?.get(id) ?? '…' : p ? `${authorShort(p)} ${p.year ?? ''} — ${p.title}` : '…';
            return (
              <div
                key={id}
                className={'tab paper' + (front === id ? ' on' : '')}
                onClick={() => setActiveTab(id)}
                onMouseDown={(e) => e.button === 1 && (e.preventDefault(), closeTab(id))}
                onContextMenu={(e) => tabMenu(e, id)}
                title={own ? name : p?.title}
              >
                <Icon name={id.startsWith('net:') ? 'network' : id.startsWith('sheet:') ? 'grid' : id.startsWith('topic:') ? 'layers' : 'fileText'} size={14} /><span className="tab-title">{name}</span>
                <b className="x" onClick={(e) => (e.stopPropagation(), closeTab(id))}><Icon name="x" size={12} /></b>
              </div>
            );
          })}
        </div>
        <button
          className="mini light ui-size"
          title={t('界面和文字大小')}
          onClick={(e) => showMenu(e, UI_SIZES.map(([v, n]) => ({ label: (ui === v ? '✓ ' : '　') + t(n) + '  ' + Math.round(v * 100) + '%', onClick: () => pickUi(v) })))}
        >
          Aa
        </button>
        <div className="seg lang-seg" title="语言 / 言語">
          <button className={lang === 'zh' ? 'on' : ''} onClick={() => setLang('zh')}>中文</button>
          <button className={lang === 'ja' ? 'on' : ''} onClick={() => setLang('ja')}>日本語</button>
        </div>
        <button
          className="mini light"
          data-tour="sync"
          onClick={(e) =>
            showMenu(e, [
              ...(isWeb
                ? ghRepo
                  ? [
                      { label: 'GitHub：' + ghRepo, disabled: true },
                      { label: sync.state === 'error' || sync.state === 'offline' ? syncLabel + (sync.msg ? '：' + sync.msg.slice(0, 60) : '') : sync.last ? t('上次同步：') + new Date(sync.last).toLocaleTimeString() : syncLabel, disabled: true },
                      ...(unsyncedCount() ? [{ label: t('还有 {n} 项等待上传', { n: unsyncedCount() }), disabled: true }] : []),
                      { label: t('立即同步'), onClick: () => syncNow() },
                      { label: t('同步设置…'), onClick: () => setShowSync(true) },
                      { divider: true, label: '' },
                    ]
                  : [{ label: t('设置 GitHub 同步…'), onClick: () => setShowSync(true) }, { divider: true, label: '' }]
                : []),
              ...(isDesktop
                ? [
                    { label: t('文献库文件夹：') + libDir, disabled: true },
                    { label: t('打开文献库文件夹'), onClick: () => libraryFolder.open() },
                    { label: t('更改文献库文件夹…'), onClick: () => libraryFolder.change() },
                    { divider: true, label: '' },
                  ]
                : []),
              { label: t('存储空间…'), onClick: () => setShowStorage(true) },
              { label: t('新手指引'), onClick: () => startTour() },
              { divider: true, label: '' },
              { label: t('导出完整备份（含 PDF）'), onClick: async () => { setStatus(t('正在打包备份…')); downloadBlob(await exportBackup(true), `research-review-backup-${new Date().toISOString().slice(0, 10)}.json`); setStatus(''); } },
              { label: t('导出数据备份（不含 PDF）'), onClick: async () => downloadBlob(await exportBackup(false), `research-review-data-${new Date().toISOString().slice(0, 10)}.json`) },
              { label: t('从备份恢复…'), onClick: () => backupInput.current?.click() },
            ])
          }
        >
          {isWeb ? (
            <>
              <span className={'sync-dot ' + (ghRepo ? sync.state : 'off')} /> {syncLabel}
            </>
          ) : (
            <>
              <Icon name="settings" size={14} /> {isDesktop ? t('数据') : t('备份')}
            </>
          )}
        </button>
        <input
          ref={backupInput}
          type="file"
          accept=".json"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            try {
              setStatus(t('正在恢复…'));
              await importBackup(await f.text());
              setStatus(t('恢复完成'));
            } catch (err) {
              setStatus(t('恢复失败：') + (err as Error).message);
            }
            setTimeout(() => setStatus(''), 4000);
          }}
        />
      </header>
      <div className="body">
        <div className="main-area" style={{ display: activeTab === 'main' ? 'flex' : 'none' }}>
          {sideHidden ? null : (
            <div className={'side-wrap' + (narrow ? ' drawer' : '')}>
              <Sidebar />
              {!narrow && <PanelResizer storageKey="rr.w.side" edge="right" min={170} max={480} />}
            </div>
          )}
          {narrow && drawer && <div className="side-backdrop" onClick={() => setDrawer(false)} />}
          <main className="content">{view.kind === 'library' ? <LibraryView /> : view.kind === 'recommend' ? <RecommendView scope={view.scope} /> : view.kind === 'questions' ? <CardView key={view.dataset ? 'ds' : 'net'} focus={view.focus} nonce={view.nonce} dataset={view.dataset} /> : view.kind === 'topic' ? <TopicView topicId={view.topicId} /> : null}
            {/* open tables stay as they were left: place, filters, steps to undo */}
            {tabs.filter((x) => x.startsWith('sheet:')).map((x) => <SheetView key={x} id={x.slice(6)} active={page === x} />)}
          </main>
        </div>
        {papersOpen.map((id) => (
          <Reader key={id} paperId={id} active={activeTab === id} />
        ))}
      </div>
      {status && <div className="status-toast">{status}</div>}
      {showSync && <SyncSettings onClose={() => setShowSync(false)} />}
      {showStorage && <StorageDialog onClose={() => setShowStorage(false)} />}
      <Tour />
      <Dialog />
      <ContextMenu />
    </div>
  );
}
