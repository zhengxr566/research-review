import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useRef, useState } from 'react';
import { db, type Paper, type QuestionLink, type QuestionRole, type ResearchQuestion } from '../db';
import { authorShort } from '../lib/citation';
import { createQuestion, deleteQuestion, ensureNets, linkPaper, moveToNet, netOf, promptDeleteNet, promptNewNet, promptRenameNet, questionTree, ROLE_COLOR, roleLabel, ROLES, unlink, updateLink, updateQuestion, wouldLoop } from '../lib/questions';
import { askText, confirmDialog, useMenu, useStore } from '../store';
import CardBoard from './CardBoard';
import { cardId, CARD_COLORS, removeCard, updateCard } from '../lib/board';
import QuestionTable from './QuestionTable';
import PaperQuestions from './PaperQuestions';
import PanelResizer from './PanelResizer';
import Icon from './Icon';
import { t } from '../i18n';

function Editable({ value, onSave, rows = 2, placeholder, className, autoFocus }: { value: string; onSave: (v: string) => void; rows?: number; placeholder?: string; className?: string; autoFocus?: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return <textarea autoFocus={autoFocus} className={className} rows={rows} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onSave(v)} />;
}

const paperLabel = (p: Paper) => `${authorShort(p)} ${p.year ?? ''}`.trim();

/** Markdown outline of the network: questions → papers by role → findings, with [@citeKey] citations */
function toMarkdown(questions: ResearchQuestion[], links: QuestionLink[], papers: Map<string, Paper>) {
  const out: string[] = [];
  for (const { q, depth } of questionTree(questions)) {
    out.push(`${'#'.repeat(Math.min(6, depth + 2))} ${q.text}`);
    if (q.note) out.push('', q.note);
    for (const r of ROLES) {
      const ls = links.filter((l) => l.questionId === q.id && l.role === r);
      if (!ls.length) continue;
      out.push('', `**${roleLabel(r)}**`, '');
      for (const l of ls) {
        const p = papers.get(l.paperId);
        if (!p) continue;
        out.push(`- ${l.finding || p.title} [@${p.citeKey}]`);
      }
    }
    out.push('');
  }
  return out.join('\n');
}

export default function QuestionView({ focus, nonce }: { focus?: string; nonce?: number }) {
  const openPaper = useStore((s) => s.openPaper);
  const setStatus = useStore((s) => s.setStatus);
  const showMenu = useMenu((s) => s.show);
  const allQuestions = useLiveQuery(() => db.questions.toArray(), []) ?? [];
  const allLinks = useLiveQuery(() => db.questionLinks.toArray(), []) ?? [];
  const nets = (useLiveQuery(() => db.questionNets.toArray(), []) ?? []).sort((a, b) => a.order - b.order);
  // the current network is chosen in the sidebar (shared state)
  const qNet = useStore((s) => s.qNet);
  const setQNet = useStore((s) => s.setQNet);
  const netId = nets.some((n) => n.id === qNet) ? qNet : nets[0]?.id ?? qNet;
  const curNet = nets.find((n) => n.id === netId);
  useEffect(() => void ensureNets(), [nets.length]);
  const questions = useMemo(() => allQuestions.filter((q) => netOf(q) === netId), [allQuestions, netId]);
  const links = useMemo(() => { const ids = new Set(questions.map((q) => q.id)); return allLinks.filter((l) => ids.has(l.questionId)); }, [allLinks, questions]);
  const [editId, setEditId] = useState<string | null>(null);
  const papers = useLiveQuery(() => db.papers.toArray(), []) ?? [];
  const paperMap = useMemo(() => new Map(papers.map((p) => [p.id, p])), [papers]);
  const [mode, setMode] = useState<'table' | 'split' | 'board'>(() => {
    const m = localStorage.getItem('rr.qMode');
    return m === 'table' ? 'table' : m === 'graph' || m === 'board' ? 'board' : 'split';
  });
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsedState] = useState<Set<string>>(() => new Set(JSON.parse(localStorage.getItem('rr.qCollapsed') || '[]')));
  const setCollapsed = (c: Set<string>) => (localStorage.setItem('rr.qCollapsed', JSON.stringify([...c])), setCollapsedState(c));
  const [addFocus, setAddFocus] = useState(0);
  const [selected, setSelected] = useState<string | null>(focus ? 'q:' + focus : null);
  const [focusNonce, setFocusNonce] = useState(0);
  const [addQuery, setAddQuery] = useState('');
  const [addRole, setAddRole] = useState<QuestionRole>('supports');
  const [panelHidden, setPanelHiddenState] = useState(() => localStorage.getItem('rr.qPanelHidden') === '1');
  const setPanelHidden = (v: boolean) => (localStorage.setItem('rr.qPanelHidden', v ? '1' : '0'), setPanelHiddenState(v));

  useEffect(() => {
    if (!focus) return;
    db.questions.get(focus).then((q) => q && setQNet(netOf(q)));
    setSelected('q:' + focus);
    setFocusNonce(Date.now());
  }, [focus, nonce]); // eslint-disable-line react-hooks/exhaustive-deps
  // another network: drop a selection that is not in it, and the filter
  const shownNet = useRef(netId);
  useEffect(() => {
    if (shownNet.current === netId) return;
    shownNet.current = netId;
    setFilter('');
    setSelected((sel) => (sel?.startsWith('q:') && !questions.some((q) => 'q:' + q.id === sel) ? null : sel));
  }, [netId, questions]);
  const setModeSaved = (m: typeof mode) => (localStorage.setItem('rr.qMode', m), setMode(m));

  const selQ = selected?.startsWith('q:') ? questions.find((q) => q.id === selected.slice(2)) : undefined;
  const selP = selected?.startsWith('p:') ? paperMap.get(selected.slice(2)) : undefined;
  const selN = useLiveQuery(async () => (selected?.startsWith('n:') ? (await db.boardCards.get(cardId(netId, selected))) ?? null : null), [selected, netId]);

  const newQuestion = async (parentId: string | null = null) => {
    const id = await createQuestion('', parentId, netId);
    setFilter('');
    setEditId(id);
    if (mode === 'board') setPanelHidden(false);
    if (parentId && collapsed.has(parentId)) { const n = new Set(collapsed); n.delete(parentId); setCollapsed(n); }
    setSelected('q:' + id);
  };

  const open = (nodeId: string) => {
    if (nodeId.startsWith('p:')) {
      const p = paperMap.get(nodeId.slice(2));
      if (p?.hasFile) openPaper(p.id);
      else setSelected(nodeId);
    } else setSelected(nodeId);
  };

  // ---- side panel: question ----
  const questionPanel = (q: ResearchQuestion) => {
    const qLinks = links.filter((l) => l.questionId === q.id);
    const children = questions.filter((c) => c.parentId === q.id);
    const tree = questionTree(questions).filter(({ q: o }) => o.id !== q.id && !wouldLoop(questions, q.id, o.id));
    const linkedIds = new Set(qLinks.map((l) => l.paperId));
    const matches = addQuery.trim()
      ? papers
          .filter((p) => !linkedIds.has(p.id) && (p.title + ' ' + p.authors.join(' ') + ' ' + (p.year ?? '')).toLowerCase().includes(addQuery.trim().toLowerCase()))
          .slice(0, 8)
      : [];
    return (
      <div className="qv-panel-body">
        <div className="qv-label">{t('研究问题')}</div>
        <Editable key={q.id} className="qv-qtext" value={q.text} rows={3} autoFocus={mode === 'board' && editId === q.id} placeholder={t('输入研究问题')} onSave={(v) => v.trim() && updateQuestion(q.id, { text: v.trim() })} />
        {nets.length > 1 && (
          <label className="field">
            <span>{t('所属网络')}</span>
            <select value={netId} onChange={async (e) => { await moveToNet(q.id, e.target.value); setSelected(null); setStatus(t('已移到「{name}」', { name: nets.find((n) => n.id === e.target.value)?.name ?? '' })); setTimeout(() => setStatus(''), 2500); }}>
              {nets.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
            </select>
          </label>
        )}
        <label className="field">
          <span>{t('上级问题')}</span>
          <select value={q.parentId ?? ''} onChange={(e) => updateQuestion(q.id, { parentId: e.target.value || null })}>
            <option value="">{t('（顶层）')}</option>
            {tree.map(({ q: o, depth }) => <option key={o.id} value={o.id}>{'　'.repeat(depth) + o.text}</option>)}
          </select>
        </label>
        <label className="field">
          <span>{t('备注 / 目前的认识')}</span>
          <Editable value={q.note} rows={3} placeholder={t('对这个问题目前的理解、还没解决的地方…')} onSave={(v) => updateQuestion(q.id, { note: v })} />
        </label>
        {children.length > 0 && (
          <div className="field">
            <span>{t('子问题')}</span>
            {children.map((c) => <div key={c.id} className="qv-child" onClick={() => (setSelected('q:' + c.id), setFocusNonce(Date.now()))}>› {c.text}</div>)}
          </div>
        )}
        <div className="row gap">
          <button onClick={() => newQuestion(q.id)}><Icon name="plus" size={13} /> {t('子问题')}</button>
          <div className="spacer" />
          <button className="danger" onClick={async () => { if (await confirmDialog(t('删除研究问题'), t('删除「{name}」？子问题会移到上一级，论文本身不会被删除。', { name: q.text.slice(0, 40) }))) { await deleteQuestion(q.id); setSelected(null); } }}>{t('删除')}</button>
        </div>

        <div className="qv-label" style={{ marginTop: 14 }}>{t('相关论文')} {qLinks.length}</div>
        <div className="qv-add">
          <div className="search-box"><Icon name="search" size={14} /><input className="search" ref={(el) => { if (el && addFocus && el.dataset.f !== String(addFocus)) { el.dataset.f = String(addFocus); el.focus(); } }} value={addQuery} placeholder={t('从文献库添加论文：搜索标题、作者…')} onChange={(e) => setAddQuery(e.target.value)} /></div>
          {matches.length > 0 && (
            <>
              <div className="pq-roles">
                {ROLES.map((r) => (
                  <button key={r} className={'pq-role' + (addRole === r ? ' on' : '')} style={addRole === r ? { background: ROLE_COLOR[r], borderColor: ROLE_COLOR[r] } : { color: ROLE_COLOR[r] }} onClick={() => setAddRole(r)}>
                    {roleLabel(r)}
                  </button>
                ))}
              </div>
              {matches.map((p) => (
                <div key={p.id} className="qv-match" onClick={() => (linkPaper(q.id, p.id, addRole), setAddQuery(''))}>
                  <Icon name="plus" size={12} /> <b>{paperLabel(p)}</b> {p.title}
                </div>
              ))}
            </>
          )}
        </div>
        {ROLES.map((r) => {
          const ls = qLinks.filter((l) => l.role === r);
          if (!ls.length) return null;
          return (
            <div key={r} className="qv-group">
              <div className="qv-role" style={{ color: ROLE_COLOR[r] }}>● {roleLabel(r)}</div>
              {ls.map((l) => {
                const p = paperMap.get(l.paperId);
                if (!p) return null;
                return (
                  <div key={l.id} className="pq-card" style={{ borderLeftColor: ROLE_COLOR[r] }}>
                    <div className="pq-q" onClick={() => (setSelected('p:' + p.id), setFocusNonce(Date.now()))} title={p.title}>
                      <b>{paperLabel(p)}</b> {p.title}
                    </div>
                    <div className="pq-row">
                      <select value={l.role} onChange={(e) => updateLink(l.id, { role: e.target.value as QuestionRole })} style={{ color: ROLE_COLOR[l.role] }}>
                        {ROLES.map((x) => <option key={x} value={x}>{roleLabel(x)}</option>)}
                      </select>
                      {p.hasFile && <button className="link-btn small" onClick={() => openPaper(p.id, l.page)}>{t('阅读')}{l.page ? ` p.${l.page}` : ''}</button>}
                      <div className="spacer" />
                      <button className="mini" title={t('从这个问题移除')} onClick={() => unlink(l.id)}><Icon name="x" size={13} /></button>
                    </div>
                    <Editable className="pq-finding" value={l.finding} placeholder={t('这篇论文对该问题的结论 / 贡献（一两句话）')} onSave={(v) => updateLink(l.id, { finding: v })} />
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    );
  };

  const paperPanel = (p: Paper) => (
    <div className="qv-panel-body">
      <div className="qv-label">{t('论文')}</div>
      <div className="qv-ptitle">{p.title}</div>
      <div className="muted small">{p.authors.join('; ')} {p.year ? `· ${p.year}` : ''} {p.journal ? `· ${p.journal}` : ''}</div>
      <div className="row gap" style={{ margin: '8px 0 4px' }}>
        {p.hasFile && <button className="primary" onClick={() => openPaper(p.id)}>{t('阅读 PDF')}</button>}
      </div>
      <PaperQuestions paperId={p.id} />
    </div>
  );

  const notePanel = (c: NonNullable<typeof selN>) => (
    <div className="qv-panel-body">
      <div className="qv-label">{t('笔记卡片')}</div>
      <Editable key={c.id} className="qv-notetext" value={c.text ?? ''} rows={14} placeholder={t('第一行是标题…')} onSave={(v) => updateCard(netId, c.ref, { text: v })} />
      <div className="qv-colors">
        <span className={'qv-color' + (!c.color ? ' on' : '')} style={{ background: '#fff' }} title={t('默认')} onClick={() => updateCard(netId, c.ref, { color: undefined })} />
        {Object.entries(CARD_COLORS).map(([k, [bg, bd]]) => (
          <span key={k} className={'qv-color' + (c.color === k ? ' on' : '')} style={{ background: bg, borderColor: bd }} onClick={() => updateCard(netId, c.ref, { color: k })} />
        ))}
        <div className="spacer" />
        <button className="danger" onClick={async () => { if (!c.text?.trim() || (await confirmDialog(t('删除卡片'), t('删除这张笔记卡片？')))) { await removeCard(netId, c.ref); setSelected(null); } }}>{t('删除')}</button>
      </div>
      <p className="muted small">{t('拖动卡片右侧的圆点连到其他卡片；双击连线添加文字。')}</p>
    </div>
  );

  const netMenu = (e: React.MouseEvent) =>
    curNet &&
    showMenu(e, [
      { label: t('重命名…'), onClick: () => promptRenameNet(curNet.id, curNet.name) },
      { label: t('新建问题网络…'), onClick: () => promptNewNet() },
      { divider: true, label: '' },
      { label: t('删除这个网络…'), danger: true, disabled: nets.length < 2, onClick: () => promptDeleteNet(curNet.id, curNet.name) },
    ]);

  const nPapers = new Set(links.map((l) => l.paperId)).size;

  return (
    <div className="qv">
      <div className="qv-main">
        <div className="toolbar">
          <h2 className="qv-title" title={t('研究问题网络')}>
            <Icon name="network" size={17} />
            <span>{curNet?.name ?? t('研究问题网络')}</span>
            <button className="mini" title={t('重命名、新建或删除网络')} onClick={netMenu}><Icon name="chevronDown" size={14} /></button>
          </h2>
          <button className="primary" onClick={() => newQuestion(null)}><Icon name="plus" size={14} /> {t('新研究问题')}</button>
          <div className="seg">
            <button className={mode === 'table' ? 'on' : ''} onClick={() => setModeSaved('table')} title={t('只看树状表')}>{t('树状表')}</button>
            <button className={mode === 'split' ? 'on' : ''} onClick={() => setModeSaved('split')} title={t('左边树状表，右边白板，选中会联动')}>{t('左右并排')}</button>
            <button className={mode === 'board' ? 'on' : ''} onClick={() => setModeSaved('board')} title={t('只看卡片白板')}>{t('白板')}</button>
          </div>
          <span className="muted small">{t('{q} 个问题 · {p} 篇论文', { q: questions.length, p: nPapers })}</span>
          <div className="spacer" />
          <div className="search-box"><Icon name="search" size={14} /><input className="search" placeholder={t('筛选问题、论文、结论…')} value={filter} onChange={(e) => setFilter(e.target.value)} /></div>
          {mode !== 'board' && (
            <>
              <button onClick={() => setCollapsed(new Set())} title={t('全部展开')}>{t('展开')}</button>
              <button onClick={() => setCollapsed(new Set(questions.map((q) => q.id)))} title={t('全部折叠')}>{t('折叠')}</button>
            </>
          )}
          <button
            disabled={!questions.length}
            title={t('复制为 Markdown，可粘贴到主题库的写作面板')}
            onClick={async () => {
              await navigator.clipboard.writeText(toMarkdown(questions, links, paperMap));
              setStatus(t('已复制大纲（Markdown）'));
              setTimeout(() => setStatus(''), 2000);
            }}
          >
            {t('复制大纲')}
          </button>
        </div>
        <div className="qv-legend">
          {ROLES.map((r) => <span key={r}><i style={{ background: ROLE_COLOR[r] }} />{roleLabel(r)}</span>)}
          <span><i className="sub" />{t('子问题')}</span>
          <span><i className="free" />{t('手动连线')}</span>
          <span className="muted">{mode === 'table' ? t('点单元格直接编辑 · 拖动 ⠿ 调整层级 · 双击论文打开 PDF') : t('白板：双击空白处新建卡片 · 拖动卡片右侧圆点连线 · 滚轮平移，Ctrl+滚轮缩放')}</span>
        </div>
        {!questions.length ? (
          <div className="empty-big">
            <div className="big"><Icon name="network" size={40} /></div>
            <p>{t('还没有研究问题。')}</p>
            <p className="muted small" style={{ maxWidth: 520, margin: '6px auto' }}>
              {t('读论文时，在右栏「问题」里把论文挂到研究问题上，或选中一句话点「研究问题」，把它作为这篇论文的结论。问题和论文会逐渐连成网络：哪些论文在回答同一个问题、谁支持谁反驳，一目了然。')}
            </p>
            <button className="primary" onClick={() => newQuestion(null)}><Icon name="plus" size={14} /> {t('新研究问题')}</button>
          </div>
        ) : (
          <div className={'qv-body ' + mode}>
            {mode !== 'board' && (
              <div key={mode} className="qv-tablepane">
                {mode === 'split' && <PanelResizer storageKey="rr.w.qtable" edge="right" min={320} max={1400} />}
                <QuestionTable
                  questions={questions}
                  links={links}
                  paperMap={paperMap}
                  selected={selected}
                  onSelect={setSelected}
                  onAddChild={(pid) => newQuestion(pid)}
                  editId={editId}
                  onEditDone={() => setEditId(null)}
                  onAddPaper={(qid) => (setSelected('q:' + qid), setPanelHidden(false), setAddFocus(Date.now()))}
                  filter={filter}
                  collapsed={collapsed}
                  setCollapsed={setCollapsed}
                />
              </div>
            )}
            {mode !== 'table' && (
              <CardBoard
                netId={netId}
                questions={questions}
                links={links}
                paperMap={paperMap}
                selected={selected}
                onSelect={setSelected}
                onOpen={open}
                onAddChild={(pid) => newQuestion(pid)}
                focusNonce={focusNonce}
                filter={filter}
              />
            )}
          </div>
        )}
      </div>
      {panelHidden ? (
        <aside key="rail" className="qv-rail" onClick={() => setPanelHidden(false)} title={t('展开侧栏')}>
          <button className="mini"><Icon name="chevronLeft" size={14} /></button>
          <span className="qv-rail-label">{selQ ? t('研究问题') + ' · ' + t('添加论文') : selP ? t('论文') : selN ? t('笔记卡片') : t('详情 / 添加论文')}</span>
        </aside>
      ) : (
      <aside key="panel" className="qv-panel">
        <PanelResizer storageKey="rr.w.qpanel" edge="left" min={280} max={720} />
        <button className="mini qv-close" title={t('折叠侧栏')} onClick={() => setPanelHidden(true)}><Icon name="chevronRight" size={14} /></button>
        {selQ ? questionPanel(selQ) : selP ? paperPanel(selP) : selN ? notePanel(selN) : (
          <div className="details-empty">{mode === 'table' ? t('选中一行，在这里查看详情、添加论文。') : t('选中表格的一行或白板上的卡片，在这里查看、编辑。双击空白处新建笔记卡片。')}</div>
        )}
      </aside>
      )}
    </div>
  );
}
