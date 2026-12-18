import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState } from 'react';
import { db, type Collection, type RecItem } from '../db';
import { addManualPaper, createCollection } from '../lib/actions';
import { norm } from '../lib/crossref';
import { buildRecommendations, clearDismissed, clearDone, dismissRec, markDone, getApiKey, RecError, scopePapers, setApiKey } from '../lib/recommend';
import { askForm, useMenu, useStore } from '../store';
import Icon from './Icon';
import { t } from '../i18n';

const cleanDoi = (d?: string) => (d ? d.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').toLowerCase().trim() : '');

function authorsShort(a: string[]) {
  const last = a.map((x) => x.split(',')[0]);
  if (!last.length) return '';
  return last.length > 3 ? `${last.slice(0, 3).join(', ')} et al.` : last.join(', ');
}

function fmtTime(ts: number) {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** collections in tree order, with depth */
function flatTree(cols: Collection[], parentId: string | null = null, depth = 0): { c: Collection; depth: number }[] {
  return cols
    .filter((c) => c.parentId === parentId)
    .sort((a, b) => a.order - b.order)
    .flatMap((c) => [{ c, depth }, ...flatTree(cols, c.id, depth + 1)]);
}

export default function RecommendView({ scope }: { scope: string }) {
  const setView = useStore((s) => s.setView);
  const setStatus = useStore((s) => s.setStatus);
  const showMenu = useMenu((s) => s.show);
  const collections = useLiveQuery(() => db.collections.toArray(), []) ?? [];
  const papers = useLiveQuery(() => db.papers.toArray(), []) ?? [];
  const rec = useLiveQuery(() => db.recommendations.get(scope), [scope]);
  const scopeCount = useLiveQuery(() => scopePapers(scope).then((p) => p.length), [scope, papers.length]) ?? 0;
  const [tab, setTab] = useState<'related' | 'latest'>('related');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const scopeName = scope === 'all' ? t('全部文献') : collections.find((c) => c.id === scope)?.name ?? '';
  const paperTitle = useMemo(() => new Map(papers.map((p) => [p.id, p.title])), [papers]);
  const inLibrary = useMemo(() => {
    const dois = new Set(papers.map((p) => cleanDoi(p.doi)).filter(Boolean));
    const titles = new Set(papers.map((p) => norm(p.title)));
    return (it: RecItem) => (!!it.doi && dois.has(it.doi)) || titles.has(norm(it.title));
  }, [papers]);

  const refresh = async () => {
    setError('');
    setBusy(t('正在获取推荐…'));
    try {
      await buildRecommendations(scope, (m) => m && setBusy(m));
    } catch (e) {
      setError(e instanceof RecError ? e.message : t('获取推荐失败：') + (e as Error).message);
    }
    setBusy('');
  };

  const add = async (it: RecItem, collectionId: string | null, name?: string) => {
    const colName = name ?? (collectionId ? collections.find((c) => c.id === collectionId)?.name ?? '' : '');
    await addManualPaper({
      title: it.title,
      authors: it.authors,
      year: it.year,
      journal: it.journal,
      volume: it.volume,
      issue: it.issue,
      pages: it.pages,
      doi: it.doi,
      url: it.url,
      abstract: it.abstract,
      collectionIds: collectionId ? [collectionId] : [],
      type: 'article',
    });
    setStatus(collectionId ? t('已加入文献库和「{name}」', { name: colName }) : t('已加入文献库'));
    setTimeout(() => setStatus(''), 2500);
  };

  /** choose the folder (collection) to put the paper in */
  const pickFolder = (e: React.MouseEvent, it: RecItem) => {
    const tree = flatTree(collections);
    showMenu(e, [
      { label: t('选择放入的文献集'), disabled: true },
      ...tree.map(({ c, depth }) => ({
        label: '　'.repeat(depth) + c.name + (c.id === scope ? t('（当前）') : ''),
        onClick: () => add(it, c.id),
      })),
      ...(tree.length ? [{ divider: true, label: '' }] : []),
      {
        label: t('新建文献集并放入…'),
        onClick: async () => {
          const r = await askForm(t('新建文献集'), [
            { key: 'name', label: t('名称'), placeholder: t('文献集名称') },
            {
              key: 'parent',
              label: t('放在'),
              type: 'select',
              value: '',
              options: [{ value: '', label: t('（顶层）') }, ...tree.map(({ c, depth }) => ({ value: c.id, label: '　'.repeat(depth) + c.name }))],
            },
          ]);
          const name = r?.name?.trim();
          if (!name) return;
          const id = await createCollection(name, r?.parent || null);
          await add(it, id, name);
        },
      },
      { label: t('只加入文献库（不放入文献集）'), onClick: () => add(it, null) },
    ]);
  };

  const list = rec ? (tab === 'related' ? rec.related : rec.latest) : [];

  const card = (it: RecItem) => {
    const have = inLibrary(it);
    const seeds = it.seedPaperIds.map((id) => paperTitle.get(id)).filter(Boolean) as string[];
    const reason = it.citesSeeds
      ? t('引用了你的 {n} 篇文献', { n: it.citesSeeds })
      : seeds.length
        ? t('与你的 {n} 篇文献相关', { n: seeds.length })
        : t('内容相符');
    return (
      <div key={it.oaId} className={'rec-card' + (have ? ' have' : '')}>
        <div className="rec-main">
          <a className="rec-title" href={it.url} target="_blank" rel="noreferrer" title={t('在浏览器中打开')}>{it.title}</a>
          <div className="rec-meta">
            {authorsShort(it.authors) && <span>{authorsShort(it.authors)}</span>}
            {it.journal && <span className="rec-journal">{it.journal}</span>}
            <span>{tab === 'latest' && it.date ? it.date : it.year}</span>
            <span>{t('被引 {n}', { n: it.citedBy })}</span>
            {it.oaUrl && <a className="rec-oa" href={it.oaUrl} target="_blank" rel="noreferrer" title={t('打开免费全文')}>{t('免费全文')}</a>}
          </div>
          <div className="rec-reason" title={seeds.join('\n')}>
            <Icon name="sparkle" size={12} /> <span className="rec-why">{reason}</span>
            {seeds.length > 0 && <span className="rec-seeds">：{seeds.slice(0, 2).join('；')}{seeds.length > 2 ? ' …' : ''}</span>}
            {!seeds.length && !!it.terms?.length && <span className="rec-terms">{it.terms.map((k) => <span key={k} className="tag">{k}</span>)}</span>}
          </div>
          {it.abstract && (
            <div className={'rec-abs' + (open[it.oaId] ? ' open' : '')} onClick={() => setOpen((o) => ({ ...o, [it.oaId]: !o[it.oaId] }))}>
              {it.abstract}
            </div>
          )}
        </div>
        <div className="rec-actions">
          {have ? (
            <span className="rec-have"><Icon name="check" size={13} /> {t('已在文献库')}</span>
          ) : (
            <button className="primary small" title={t('选择放入哪个文献集')} onClick={(e) => pickFolder(e, it)}>
              <Icon name="plus" size={13} /> {t('加入文献库')} <Icon name="chevronDown" size={11} />
            </button>
          )}
          <button className="small" onClick={() => window.open(it.url, '_blank')}><Icon name="external" size={13} /> {t('打开')}</button>
          <button className="small" title={t('已经整理完，从列表移除（更新推荐后也不会再出现）')} onClick={() => markDone(scope, it.oaId)}><Icon name="check" size={13} /> {t('已整理')}</button>
          <button className="small ghost" title={t('不再推荐这篇')} onClick={() => dismissRec(scope, it.oaId)}><Icon name="x" size={13} /> {t('不感兴趣')}</button>
        </div>
      </div>
    );
  };

  return (
    <div className="rec-view">
      <div className="toolbar" data-tour="recommend">
        <h2>{t('推荐文献')}</h2>
        <select value={scope} onChange={(e) => setView({ kind: 'recommend', scope: e.target.value })} title={t('根据哪个文献集推荐')}>
          <option value="all">{t('全部文献')}</option>
          {flatTree(collections).map(({ c, depth }) => (
            <option key={c.id} value={c.id}>{'　'.repeat(depth) + c.name}</option>
          ))}
        </select>
        <button className="primary" disabled={!!busy || !scopeCount} onClick={refresh}>
          <Icon name="refresh" size={14} /> {rec ? t('更新推荐') : t('获取推荐')}
        </button>
        <span className="muted small rec-updated">
          {busy || (rec ? t('上次更新：{time}', { time: fmtTime(rec.updatedAt) }) : '')}
        </span>
        <div className="spacer" />
        {rec && (
          <div className="seg">
            <button className={tab === 'related' ? 'on' : ''} onClick={() => setTab('related')}>{t('最相关')} {rec.related.length}</button>
            <button className={tab === 'latest' ? 'on' : ''} onClick={() => setTab('latest')}>{t('最新')} {rec.latest.length}</button>
          </div>
        )}
        <button
          className="mini"
          title={t('更多')}
          onClick={(e) =>
            showMenu(e, [
              {
                label: t('设置 OpenAlex API Key（可选）…'),
                onClick: async () => {
                  const r = await askForm(t('OpenAlex API Key（可选）'), [{ key: 'k', label: '', value: getApiKey(), placeholder: 'api key' }], t('保存'), t('不设置也能用：未设置时使用公共免费额度（每天有限）。可在 openalex.org/settings/api 免费申请自己的 Key。留空保存即清除。'));
                  if (r) setApiKey(r.k.trim());
                },
              },
              { label: t('恢复「不感兴趣」的论文（下次更新时生效）'), disabled: !rec?.dismissed.length, onClick: () => clearDismissed(scope) },
              { label: t('恢复「已整理」的论文（下次更新时生效）'), disabled: !rec?.done?.length, onClick: () => clearDone(scope) },
            ])
          }
        >
          <Icon name="more" size={15} />
        </button>
      </div>

      {error && <div className="rec-error">{error}</div>}
      {rec && !busy && rec.paperCount === undefined && (
        <div className="rec-basis"><div className="rec-warn">{t('推荐方法已改进（加入了按内容关键词匹配），请点「更新推荐」重新获取。')}</div></div>
      )}
      {rec && !busy && rec.paperCount !== undefined && (
        <div className="rec-basis">
          <div>
            {t('依据：{name} 的 {n} 篇文献', { name: scopeName, n: rec.paperCount ?? rec.seedCount })}
            {rec.paperCount !== undefined && (
              <span className="muted">{' · '}{t('其中 {k} 篇在 OpenAlex 找到，用于引用关系', { k: rec.seedCount })}</span>
            )}
          </div>
          {!!rec.keywords?.length && (
            <div className="rec-kw">
              <span className="muted">{t('内容关键词：')}</span>
              {rec.keywords.map((k) => <span key={k} className="tag">{k}</span>)}
            </div>
          )}
          {!!rec.badDoi?.length && (
            <div className="rec-warn">
              {t('以下文献的 DOI 指向了另一篇论文（可能是从参考文献里误读的），已跳过。请在详情里修改或清空 DOI：')}
              {rec.badDoi.map((b) => (
                <div key={b.paperId} className="rec-warn-item">
                  · {paperTitle.get(b.paperId) ?? b.paperId} — <code>{b.doi}</code> → {b.oaTitle}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="rec-list">
        {!scopeCount ? (
          <div className="empty-big">
            <div className="big"><Icon name="sparkle" size={40} /></div>
            <p>{t('「{name}」里还没有文献。先放入几篇论文，再来获取推荐。', { name: scopeName })}</p>
          </div>
        ) : !rec ? (
          <div className="empty-big">
            <div className="big"><Icon name="sparkle" size={40} /></div>
            <p>{t('根据「{name}」中的 {n} 篇文献，查找相关性高的论文和最新发表的论文。', { name: scopeName, n: scopeCount })}</p>
            <p className="muted small">{t('数据来自 OpenAlex，只在你点击时联网更新。')}</p>
            <button className="primary" disabled={!!busy} onClick={refresh}><Icon name="refresh" size={14} /> {busy || t('获取推荐')}</button>
          </div>
        ) : !list.length ? (
          <div className="empty-big"><p>{tab === 'latest' ? t('近三年没有找到相关的新论文') : t('没有找到相关论文')}</p></div>
        ) : (
          <>
            <div className="rec-hint muted small">
              {tab === 'related' ? t('按相关度排序：与你文献内容关键词的相符程度，加上引用关系（相关文献、共同参考文献、引用了你的文献）') : t('近三年发表、与你的文献内容相符或引用了它们的论文，按发表时间排序')}
            </div>
            {list.map(card)}
          </>
        )}
      </div>
    </div>
  );
}
