import { plainText } from '../lib/rich';
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useState } from 'react';
import { db, type CardKind } from '../db';
import { boardMarkdown, createCard, freeSpot, kindLabel, placeCard, removeFromBoard } from '../lib/cards';
import { useCardTypes } from '../lib/cardTypes';
import { ensureNets, moveNetMenu, promptDeleteNet, promptNewNet, promptRenameNet } from '../lib/questions';
import { createSampleNet } from '../lib/sampleNet';
import { useMenu, useStore } from '../store';
import GridBoard from './GridBoard';
import CardTable, { LayoutSwitch, useCardLayout } from './CardTable';
import CardPanel, { CardReader } from './CardPanel';
import PanelResizer from './PanelResizer';
import MapBoard from './MapBoard';
import RegionPanel, { CardRegions } from './RegionPanel';
import { mapMarkdown, placeInRegion, useBaseMap } from '../lib/maps';
import Icon from './Icon';
import { t } from '../i18n';

type Mode = 'table' | 'split' | 'board';

/** Card networks: the card dataset (table) and a whiteboard of the current network, side by side */
export default function CardView({ focus, nonce, dataset }: { focus?: string; nonce?: number; dataset?: boolean }) {
  const openPaper = useStore((s) => s.openPaper);
  const setStatus = useStore((s) => s.setStatus);
  const wide = useStore((s) => s.wide);
  const setWide = useStore((s) => s.setWide);
  const viewOnly = useStore((s) => s.boardView);
  const setBoardView = useStore((s) => s.setBoardView);
  const showMenu = useMenu((s) => s.show);
  const allCards = useLiveQuery(() => db.cards.toArray(), []) ?? [];
  const types = useCardTypes((s) => s.types);
  const KINDS = types.map((x) => x.id);
  const links = useLiveQuery(() => db.cardLinks.toArray(), []) ?? [];
  const placedAll = useLiveQuery(() => db.boardCards.toArray(), []) ?? [];
  const papers = useLiveQuery(() => db.papers.toArray(), []) ?? [];
  const nets = (useLiveQuery(() => db.questionNets.toArray(), []) ?? []).sort((a, b) => a.order - b.order);
  const netFolders = useLiveQuery(() => db.netFolders.toArray(), []) ?? [];
  const qNet = useStore((s) => s.qNet);
  const netId = nets.some((n) => n.id === qNet) ? qNet : nets[0]?.id ?? qNet;
  const curNet = nets.find((n) => n.id === netId);
  useEffect(() => void ensureNets(), [nets.length]);

  const cards = useMemo(() => new Map(allCards.map((c) => [c.id, c])), [allCards]);
  const paperMap = useMemo(() => new Map(papers.map((p) => [p.id, p])), [papers]);
  const onBoard = useMemo(() => new Set(placedAll.filter((b) => b.netId === netId && b.ref.startsWith('c:')).map((b) => b.ref.slice(2))), [placedAll, netId]);
  // map networks: the base map, the region picked on it, and the regions each card belongs to
  const mapKind = dataset ? undefined : curNet?.map;
  const baseMap = useBaseMap(mapKind);
  const [region, setRegion] = useState<string | null>(null);
  const [linkFrom, setLinkFrom] = useState<string | null>(null); // drawing a line: the region it starts from
  const regionsOf = useMemo(() => new Map(placedAll.filter((b) => b.netId === netId && b.ref.startsWith('c:')).map((b) => [b.ref.slice(2), b.regions ?? []])), [placedAll, netId]);
  const boardNames = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const b of placedAll) {
      if (!b.ref.startsWith('c:')) continue;
      const n = nets.find((x) => x.id === b.netId)?.name;
      if (n) m.set(b.ref.slice(2), [...(m.get(b.ref.slice(2)) ?? []), n]);
    }
    return m;
  }, [placedAll, nets]);

  const [modeState, setModeState] = useState<Mode>(() => (['table', 'split', 'board'].includes(localStorage.getItem('rr.cMode') ?? '') ? (localStorage.getItem('rr.cMode') as Mode) : 'board'));
  const mode: Mode = dataset ? 'table' : modeState;
  const setMode = (m: Mode) => (localStorage.setItem('rr.cMode', m), setModeState(m));
  const [scopeAll, setScopeAll] = useState(() => localStorage.getItem('rr.cScope') === 'all');
  const showAll = dataset || scopeAll;
  const [kindFilter, setKindFilter] = useState<CardKind | ''>('');
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string | null>(focus ?? null);
  const [focusNonce, setFocusNonce] = useState(0);
  // network view: a dock on the right with the card library and the card details in the same place
  const [dockOpen, setDockOpenState] = useState(() => localStorage.getItem('rr.dockOpen') !== '0'); // open unless the user collapsed it
  const setDockOpen = (v: boolean) => (localStorage.setItem('rr.dockOpen', v ? '1' : '0'), setDockOpenState(v));
  // like the paper details: the panel sits beside the board and takes its own width (on phones it becomes a drawer)
  const pinned = true;
  const [tab, setTab] = useState<'lib' | 'detail'>(() => (localStorage.getItem('rr.dockTab') === 'lib' ? 'lib' : 'detail'));
  const showTab = (v: 'lib' | 'detail') => (localStorage.setItem('rr.dockTab', v), setTab(v), setDockOpen(true));
  /** a card picked on the board shows its details; a collapsed panel stays collapsed so the board does not jump (on phones it opens as a drawer) */
  const pickOnBoard = (id: string | null) => {
    setSelected(id);
    const phone = matchMedia('(max-width: 560px)').matches;
    if (id && (dockOpen || phone)) showTab('detail');
    else if (!id && phone) setDockOpenState(false); // tapping the board closes the drawer
  };
  const [libLayout, setLibLayout] = useCardLayout('rr.cLibLayout');
  const [dsLayout, setDsLayout] = useCardLayout('rr.cDsLayout', 'grid');
  const [panelHidden, setPanelHiddenState] = useState(() => localStorage.getItem('rr.qPanelHidden') === '1');
  const setPanelHidden = (v: boolean) => (localStorage.setItem('rr.qPanelHidden', v ? '1' : '0'), setPanelHiddenState(v));

  useEffect(() => {
    if (!focus) return;
    setSelected(focus);
    setFocusNonce(Date.now());
  }, [focus, nonce]);

  useEffect(() => (setRegion(null), setLinkFrom(null)), [netId]);
  useEffect(() => {
    // a card opened from elsewhere (sidebar, connections): its region becomes the current one
    const rs = mapKind && selected ? regionsOf.get(selected) : undefined;
    if (rs?.length && !(region && rs.includes(region))) setRegion(rs[0]);
  }, [mapKind, selected, focusNonce, regionsOf]); // eslint-disable-line react-hooks/exhaustive-deps

  // table rows: this board's cards (in board order) or the whole dataset
  const yOf = useMemo(() => new Map(placedAll.filter((b) => b.netId === netId).map((b) => [b.ref.slice(2), b.y])), [placedAll, netId]);
  const f = filter.trim().toLowerCase();
  const rows = allCards
    .filter((c) => (showAll || onBoard.has(c.id)) && (!kindFilter || c.kind === kindFilter))
    .filter((c) => !f || (c.title + ' ' + plainText(c.note) + ' ' + c.rows.map((r) => r.text).join(' ') + ' ' + (c.paperId ? paperMap.get(c.paperId)?.title ?? '' : '')).toLowerCase().includes(f))
    .sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || (showAll ? b.updatedAt - a.updatedAt : (yOf.get(a.id) ?? 0) - (yOf.get(b.id) ?? 0)));

  const boardVisible = mode !== 'table';
  /** on a map a card needs a region: says so when none is picked */
  const needRegion = () => {
    if (!mapKind || region) return false;
    setStatus(t('请先在地图上点一个区域'));
    setTimeout(() => setStatus(''), 2500);
    return true;
  };
  const place = async (id: string) => {
    const c = cards.get(id);
    if (!c) return;
    if (mapKind) {
      if (needRegion()) return;
      await placeInRegion(netId, id, region!);
      setSelected(id);
      return;
    }
    const s = await freeSpot(netId, c.kind);
    await placeCard(netId, id, s.x, s.y);
    setSelected(id);
    setFocusNonce(Date.now());
  };
  const newCard = async (kind: CardKind) => {
    if (needRegion()) return;
    const id = await createCard(kind);
    if (mapKind) await placeInRegion(netId, id, region!);
    else if (!dataset) await place(id);
    setSelected(id);
    setPanelHidden(false);
    if (!dataset) showTab('detail');
  };
  const openPdf = (paperId: string, page?: number) => {
    if (paperMap.get(paperId)?.hasFile) openPaper(paperId, page);
  };

  const netMenu = (e: React.MouseEvent) =>
    curNet &&
    showMenu(e, [
      { label: t('重命名…'), onClick: () => promptRenameNet(curNet.id, curNet.name) },
      { label: t('新建卡片网络…'), onClick: () => promptNewNet(curNet.folderId ?? null) },
      { label: t('移到文件夹'), submenu: moveNetMenu(curNet.id, curNet.folderId, netFolders) },
      { label: t('添加示例网络（日语，展示所有功能）'), onClick: async () => useStore.getState().setQNet(await createSampleNet()) },
      { divider: true, label: '' },
      { label: t('删除这个网络…'), danger: true, disabled: nets.length < 2, onClick: () => promptDeleteNet(curNet.id, curNet.name) },
    ]);
  const newMenu = (e: React.MouseEvent) => showMenu(e, KINDS.map((k: string) => ({ label: t('新建「{k}」卡片', { k: kindLabel(k) }), onClick: () => newCard(k) })));

  const sel = selected ? cards.get(selected) : undefined;

  const panelFor = (c: NonNullable<typeof sel>) => (
    <CardPanel
      key={c.id}
      card={c}
      cards={cards}
      links={links}
      paperMap={paperMap}
      onBoard={dataset ? null : onBoard.has(c.id)}
      boards={boardNames.get(c.id) ?? []}
      onSelect={(id) => (setSelected(id), setFocusNonce(Date.now()))}
      onOpenPdf={openPdf}
      onPlace={() => place(c.id)}
      onRemoveFromBoard={() => removeFromBoard(netId, c.id)}
    />
  );

  if (!dataset)
    return (
      <div className={'qv cards net' + (dockOpen && pinned ? ' docked' : '')}>
        <div className="qv-main">
          <div className="toolbar">
            <h2 className="qv-title" title={t('卡片网络')}>
              <Icon name={mapKind ? 'globe' : 'network'} size={17} />
              <span>{curNet?.name ?? t('卡片网络')}</span>
              {!viewOnly && <button className="mini" title={t('重命名、新建或删除网络')} onClick={netMenu}><Icon name="chevronDown" size={14} /></button>}
            </h2>
            <span className="seg small qv-lock">
              <button className={viewOnly ? '' : 'on'} onClick={() => setBoardView(false)}><Icon name="pen" size={13} /> {t('编辑')}</button>
              <button className={viewOnly ? 'on' : ''} onClick={() => setBoardView(true)} title={t('仅查看：可以移动、缩放和点开卡片，但不会改动任何内容（适合 iPad）')}><Icon name="book" size={13} /> {t('仅查看')}</button>
            </span>
            <span className="muted small qv-count">{t('{n} 张卡片 · {l} 条连线', { n: onBoard.size, l: links.filter((l) => !l.inside && onBoard.has(l.from) && onBoard.has(l.to)).length })}</span>
            <div className="spacer" />
            <button className={'qv-max' + (wide ? ' on' : '')} title={wide ? t('显示左侧栏') : t('隐藏左侧栏，让白板最大')} onClick={() => setWide(!wide)}>{wide ? '⇤ ' + t('侧栏') : '⤢ ' + t('最大化')}</button>
            <button
              className="qv-copy"
              title={mapKind ? t('复制为 Markdown：区域 → 卡片 → 条目，附文献引用') : t('复制为 Markdown：主题 → 卡片 → 条目，附文献引用')}
              onClick={async () => {
                await navigator.clipboard.writeText(await (mapKind ? mapMarkdown(netId) : boardMarkdown(netId)));
                setStatus(t('已复制大纲（Markdown）'));
                setTimeout(() => setStatus(''), 2000);
              }}
            >
              {t('复制大纲')}
            </button>
            {!viewOnly && <button className={dockOpen && tab === 'lib' ? 'on' : ''} title={t('在右侧打开卡片库，把卡片拖到白板上')} onClick={() => (dockOpen && tab === 'lib' ? setDockOpen(false) : showTab('lib'))}>
              <Icon name="table" size={13} /> {t('卡片库')}
            </button>}
          </div>
          <div className="qv-body board">
            {mapKind && curNet ? (
              <MapBoard
                key={netId}
                net={curNet}
                map={baseMap}
                cards={cards}
                links={links}
                regionsOf={regionsOf}
                region={region}
                selected={selected}
                focusNonce={focusNonce}
                linkFrom={viewOnly ? null : linkFrom}
                onLinkFrom={setLinkFrom}
                onPickRegion={(id) => {
                  setRegion(id);
                  setSelected(null);
                  if (id !== null) showTab('detail');
                  else if (matchMedia('(max-width: 560px)').matches) setDockOpenState(false); // as on the whiteboard: tapping beside the drawer closes it
                }}
                onPickCard={(id, r) => (setRegion(r), pickOnBoard(id))}
                viewOnly={viewOnly}
              />
            ) : <GridBoard netId={netId} cards={cards} links={links} paperMap={paperMap} selected={selected} onSelect={pickOnBoard} onOpenPdf={openPdf} focusNonce={focusNonce} filter={viewOnly ? '' : filter} viewOnly={viewOnly} />}
          </div>
        </div>
        {!dockOpen && (
          <div className="qv-rail dock-rail" title={t('展开右侧面板')} onClick={() => showTab(tab)}>
            <Icon name="chevronLeft" size={14} />
          </div>
        )}
        {dockOpen && (
          <aside className={'cv-dock' + (pinned ? ' pinned' : '')}>
            <PanelResizer storageKey="rr.w.dock" edge="left" min={200} max={900} />
            <div className="cv-dock-tabs">
              {!viewOnly && <button className={tab === 'lib' ? 'on' : ''} onClick={() => showTab('lib')}>{t('卡片库')}</button>}
              <button className={tab === 'detail' || viewOnly ? 'on' : ''} onClick={() => showTab('detail')}>{t('卡片详情')}</button>
              <div className="spacer" />
              <button className="mini" title={t('关闭')} onClick={() => setDockOpen(false)}>✕</button>
            </div>
            {mapKind && sel && (tab === 'detail' || viewOnly) && baseMap && (
              <CardRegions netId={netId} map={baseMap} cardId={sel.id} regions={regionsOf.get(sel.id)} onOpen={(id) => (setRegion(id), setSelected(null))} viewOnly={viewOnly} />
            )}
            {mapKind && !sel && region !== null && curNet && (tab === 'detail' || viewOnly) ? (
              <RegionPanel key={region} net={curNet} map={baseMap} region={region} cards={cards} regionsOf={regionsOf} onPickCard={setSelected} onNewCard={newCard} onLibrary={() => (setScopeAll(true), showTab('lib'))} onDrawLine={() => setLinkFrom(region)} onPickRegion={setRegion} viewOnly={viewOnly} />
            ) : viewOnly ? (
              sel ? (
                <CardReader key={sel.id} card={sel} cards={cards} links={links} paperMap={paperMap} onSelect={(id) => (setSelected(id), setFocusNonce(Date.now()))} onOpenPdf={openPdf} />
              ) : (
                <div className="details-empty">{t('仅查看模式：点卡片在这里阅读内容；拖动移动，双指缩放。要修改请切换到「编辑」。')}</div>
              )
            ) : tab === 'lib' ? (
              <div className="cv-lib">
                <div className="cv-lib-bar">
                  <span className="seg small">
                    <button className={!scopeAll ? 'on' : ''} onClick={() => (setScopeAll(false), localStorage.setItem('rr.cScope', 'board'))}>{t('本网络')}</button>
                    <button className={scopeAll ? 'on' : ''} onClick={() => (setScopeAll(true), localStorage.setItem('rr.cScope', 'all'))}>{t('全部卡片')}</button>
                  </span>
                  <div className="search-box"><Icon name="search" size={13} /><input className="search" placeholder={t('筛选卡片…')} value={filter} onChange={(e) => setFilter(e.target.value)} /></div>
                </div>
                <div className="cv-lib-bar">
                  {['', ...KINDS].map((k) => (
                    <button key={k} className={'ct-kindbtn' + (kindFilter === k ? ' on' : '')} style={k ? { ['--tc' as string]: types.find((x) => x.id === k)?.color } : undefined} onClick={() => setKindFilter(k)}>{k ? <><i />{kindLabel(k)}</> : t('全部')}</button>
                  ))}
                  <button className="mini" title={t('新卡片')} onClick={newMenu}><Icon name="plus" size={13} /></button>
                  <div className="spacer" />
                  <LayoutSwitch value={libLayout} onChange={setLibLayout} />
                </div>
                <CardTable rows={rows} cards={cards} links={links} paperMap={paperMap} onBoard={onBoard} boardNames={boardNames} selected={selected} onSelect={(id) => (setSelected(id), setFocusNonce(Date.now()))} onPlace={place} placeLabel={mapKind ? (region ? t('放到所选区域') : t('放到地图')) : undefined} offHint={mapKind ? t('不在这张地图上：拖到地图的一个区域') : undefined} onOpen={(id) => (setSelected(id), showTab('detail'))} compact grid={libLayout === 'grid'} />
                <div className="muted small cv-lib-hint">{mapKind ? t('把卡片拖到地图的一个区域即可放入；双击查看详情') : libLayout === 'grid' ? t('把卡片拖到白板上即可放入；双击查看详情') : t('把行拖到白板上即可放入；双击行查看详情')}</div>
              </div>
            ) : sel ? (
              panelFor(sel)
            ) : (
              <div className="details-empty">{mapKind ? t('点地图上的一个区域，在这里给它添加卡片、选颜色、画连线。') : t('点白板上的卡片，在这里编辑。双击空白处新建卡片，拖动卡片边上的圆点连线；按住 Shift 拖动或点卡片可以多选，一起移动。')}</div>
            )}
          </aside>
        )}
      </div>
    );

  return (
    <div className="qv cards">
      <div className="qv-main">
        <div className="toolbar">
          {dataset ? (
            <h2 className="qv-title"><Icon name="table" size={17} /><span>{t('卡片数据集')}</span></h2>
          ) : (
            <h2 className="qv-title" title={t('卡片网络')}>
              <Icon name="network" size={17} />
              <span>{curNet?.name ?? t('卡片网络')}</span>
              <button className="mini" title={t('重命名、新建或删除网络')} onClick={netMenu}><Icon name="chevronDown" size={14} /></button>
            </h2>
          )}
          <button className="primary" onClick={newMenu}><Icon name="plus" size={14} /> {t('新卡片')}</button>
          {!dataset && (
            <div className="seg">
              <button className={mode === 'table' ? 'on' : ''} onClick={() => setMode('table')} title={t('只看卡片数据集')}>{t('数据集')}</button>
              <button className={mode === 'split' ? 'on' : ''} onClick={() => setMode('split')} title={t('左边数据集，右边白板，选中会联动')}>{t('左右并排')}</button>
              <button className={mode === 'board' ? 'on' : ''} onClick={() => setMode('board')} title={t('只看白板')}>{t('白板')}</button>
            </div>
          )}
          <span className="muted small">{dataset ? t('{n} 张卡片', { n: allCards.length }) : t('{n} 张卡片 · {l} 条连线', { n: onBoard.size, l: links.filter((l) => !l.inside && onBoard.has(l.from) && onBoard.has(l.to)).length })}</span>
          <div className="spacer" />
          <button className={wide ? 'on' : ''} title={wide ? t('显示左侧栏') : t('隐藏左侧栏，让白板最大')} onClick={() => setWide(!wide)}>{wide ? '⇤ ' + t('侧栏') : '⤢ ' + t('最大化')}</button>
          <div className="search-box"><Icon name="search" size={14} /><input className="search" placeholder={t('筛选卡片…')} value={filter} onChange={(e) => setFilter(e.target.value)} /></div>
          {!dataset && (
            <button
              title={t('复制为 Markdown：输出 → 理解 → 条目，附文献引用')}
              onClick={async () => {
                await navigator.clipboard.writeText(await boardMarkdown(netId));
                setStatus(t('已复制大纲（Markdown）'));
                setTimeout(() => setStatus(''), 2000);
              }}
            >
              {t('复制大纲')}
            </button>
          )}
        </div>
        {mode !== 'board' && (
          <div className="qv-legend ct-filters">
            {!dataset && (
              <span className="seg small">
                <button className={!scopeAll ? 'on' : ''} onClick={() => (setScopeAll(false), localStorage.setItem('rr.cScope', 'board'))}>{t('本网络')}</button>
                <button className={scopeAll ? 'on' : ''} onClick={() => (setScopeAll(true), localStorage.setItem('rr.cScope', 'all'))}>{t('全部卡片')}</button>
              </span>
            )}
            {['', ...KINDS].map((k) => (
              <button key={k} className={'ct-kindbtn' + (kindFilter === k ? ' on' : '')} style={k ? { ['--tc' as string]: types.find((x) => x.id === k)?.color } : undefined} onClick={() => setKindFilter(k)}>{k ? <><i />{kindLabel(k)}</> : t('全部类型')}</button>
            ))}
            {boardVisible && <span className="muted">{t('把行拖到右边白板上即可放入')}</span>}
            <div className="spacer" />
            <LayoutSwitch value={dsLayout} onChange={setDsLayout} />
          </div>
        )}
        <div className={'qv-body ' + mode}>
          {mode !== 'board' && (
            <div key={mode} className="qv-tablepane">
              {mode === 'split' && <PanelResizer storageKey="rr.w.ctable" edge="right" min={320} max={1400} />}
              <CardTable rows={rows} cards={cards} links={links} paperMap={paperMap} onBoard={dataset ? null : onBoard} boardNames={boardNames} selected={selected} onSelect={setSelected} onPlace={boardVisible ? place : undefined} compact={mode === 'split'} grid={dsLayout === 'grid'} />
            </div>
          )}
          {boardVisible && <GridBoard netId={netId} cards={cards} links={links} paperMap={paperMap} selected={selected} onSelect={setSelected} onOpenPdf={openPdf} focusNonce={focusNonce} filter={filter} />}
        </div>
      </div>
      {mode !== 'table' && !sel ? null : panelHidden ? (
        <aside key="rail" className="qv-rail" onClick={() => setPanelHidden(false)} title={t('展开侧栏')}>
          <button className="mini"><Icon name="chevronLeft" size={14} /></button>
          <span className="qv-rail-label">{sel ? sel.title || kindLabel(sel.kind) : t('卡片详情')}</span>
        </aside>
      ) : (
        <aside key="panel" className="qv-panel">
          <PanelResizer storageKey="rr.w.qpanel" edge="left" min={280} max={720} />
          <button className="mini qv-close" title={t('折叠侧栏')} onClick={() => setPanelHidden(true)}><Icon name="chevronRight" size={14} /></button>
          {sel ? (
            panelFor(sel)
          ) : (
            <div className="details-empty">{t('选中数据集的一行或白板上的卡片，在这里编辑。白板上：双击空白处新建卡片，拖动卡片右侧的圆点连线，卡片会对齐网格。')}</div>
          )}
        </aside>
      )}
    </div>
  );
}
