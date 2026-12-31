import { useMemo, useState } from 'react';
import type { Paper, Topic, TopicItem } from '../db';
import { downloadBlob } from '../lib/actions';
import { inTextCitation } from '../lib/citation';
import { useStore } from '../store';
import Icon from './Icon';
import { markInk } from '../lib/marks';
import { t } from '../i18n';

type Mode = 'catlabel' | 'label' | 'matrix';

interface Row {
  category?: { name: string; color: string };
  label: string;
  items: TopicItem[];
  papers: Paper[];
  categories: string[];
}

const NO_LABEL = '__none__';
const lbl = (l: string) => (l === NO_LABEL ? t('（无标注）') : l);

export default function TopicTable({
  topic,
  items,
  paperMap,
  onInsert,
}: {
  topic: Topic;
  items: TopicItem[];
  paperMap: Map<string, Paper>;
  onInsert: (md: string) => void;
}) {
  const [mode, setMode] = useState<Mode>('catlabel');
  const [showExcerpts, setShowExcerpts] = useState(false);
  const openPaper = useStore((s) => s.openPaper);
  const catName = (id: string | null) => topic.categories.find((c) => c.id === id)?.name ?? t('未分类');
  const catOrder = (id: string | null) => {
    const i = topic.categories.findIndex((c) => c.id === id);
    return i < 0 ? 9999 : i;
  };

  const uniqPapers = (its: TopicItem[]) => {
    const seen = new Set<string>();
    const out: Paper[] = [];
    for (const i of its) {
      const p = paperMap.get(i.paperId);
      if (p && !seen.has(p.id)) (seen.add(p.id), out.push(p));
    }
    return out.sort((a, b) => (a.year ?? 0) - (b.year ?? 0));
  };

  const rows: Row[] = useMemo(() => {
    if (mode === 'catlabel') {
      const groups = new Map<string, { catId: string | null; label: string; items: TopicItem[] }>();
      for (const it of items) {
        const labels = it.labels.length ? it.labels : [NO_LABEL];
        for (const l of labels) {
          const k = (it.categoryId ?? '') + '\u0000' + l;
          if (!groups.has(k)) groups.set(k, { catId: it.categoryId, label: l, items: [] });
          groups.get(k)!.items.push(it);
        }
      }
      return [...groups.values()]
        .sort((a, b) => catOrder(a.catId) - catOrder(b.catId) || (a.label === NO_LABEL ? 1 : b.label === NO_LABEL ? -1 : a.label.localeCompare(b.label)))
        .map((g) => {
          const c = topic.categories.find((x) => x.id === g.catId);
          return { category: { name: c?.name ?? t('未分类'), color: c?.color ?? '#e5e7eb' }, label: g.label, items: g.items, papers: uniqPapers(g.items), categories: [catName(g.catId)] };
        });
    }
    const groups = new Map<string, TopicItem[]>();
    for (const it of items) for (const l of it.labels.length ? it.labels : [NO_LABEL]) (groups.get(l) ?? groups.set(l, []).get(l)!).push(it);
    return [...groups.entries()]
      .sort((a, b) => (a[0] === NO_LABEL ? 1 : b[0] === NO_LABEL ? -1 : b[1].length - a[1].length || a[0].localeCompare(b[0])))
      .map(([label, its]) => ({ label, items: its, papers: uniqPapers(its), categories: [...new Set(its.map((i) => catName(i.categoryId)))] }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, items, topic, paperMap]);

  // literature matrix: papers × labels
  const allLabels = useMemo(() => [...new Set(items.flatMap((i) => i.labels))].sort(), [items]);
  const matrixPapers = useMemo(() => uniqPapers(items), [items, paperMap]); // eslint-disable-line react-hooks/exhaustive-deps

  const cite = (p: Paper) => inTextCitation(p);

  const toMarkdown = () => {
    if (mode === 'matrix') {
      const head = `| ${t('文献')} | ${allLabels.join(' | ')} |\n|---|${allLabels.map(() => ':-:').join('|')}|`;
      const body = matrixPapers
        .map((p) => `| ${cite(p)} [@${p.citeKey}] | ${allLabels.map((l) => (items.some((i) => i.paperId === p.id && i.labels.includes(l)) ? '●' : '')).join(' | ')} |`)
        .join('\n');
      return head + '\n' + body;
    }
    const head = mode === 'catlabel' ? t('| 分类 | 标注主题 | 摘录数 | 引用文献 |\n|---|---|---:|---|') : t('| 标注主题 | 所属分类 | 摘录数 | 引用文献 |\n|---|---|---:|---|');
    const body = rows
      .map((r) => {
        const cites = r.papers.map((p) => `[@${p.citeKey}]`).join('; ');
        return mode === 'catlabel'
          ? `| ${r.category!.name} | ${lbl(r.label)} | ${r.items.length} | ${cites} |`
          : `| ${lbl(r.label)} | ${r.categories.join(t('、'))} | ${r.items.length} | ${cites} |`;
      })
      .join('\n');
    return head + '\n' + body;
  };

  const toCSV = () => {
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
    if (mode === 'matrix') {
      return [[t('文献'), ...allLabels], ...matrixPapers.map((p) => [cite(p), ...allLabels.map((l) => (items.some((i) => i.paperId === p.id && i.labels.includes(l)) ? '1' : ''))])]
        .map((r) => r.map(esc).join(','))
        .join('\n');
    }
    const lines = [[t('分类'), t('标注主题'), t('摘录数'), t('引用文献')].map(esc).join(',')];
    for (const r of rows) lines.push([r.category?.name ?? r.categories.join(t('、')), lbl(r.label), String(r.items.length), r.papers.map((p) => `(${cite(p)})`).join('; ')].map(esc).join(','));
    return '﻿' + lines.join('\n');
  };

  // rowSpan for category column
  const spans = rows.map((r, i) => {
    if (mode !== 'catlabel') return 1;
    if (i > 0 && rows[i - 1].category!.name === r.category!.name) return 0;
    let n = 1;
    while (i + n < rows.length && rows[i + n].category!.name === r.category!.name) n++;
    return n;
  });

  return (
    <div className="topic-table">
      <div className="tt-head">
        <h3><Icon name="table" size={15} /> {t('主题 - 文献对照表')} <span className="muted small">{t('根据分类与标注自动生成')}</span></h3>
        <div className="seg">
          <button className={mode === 'catlabel' ? 'on' : ''} onClick={() => setMode('catlabel')}>{t('分类 × 标注')}</button>
          <button className={mode === 'label' ? 'on' : ''} onClick={() => setMode('label')}>{t('按标注')}</button>
          <button className={mode === 'matrix' ? 'on' : ''} onClick={() => setMode('matrix')}>{t('文献矩阵')}</button>
        </div>
        {mode !== 'matrix' && (
          <label className="chk small">
            <input type="checkbox" checked={showExcerpts} onChange={(e) => setShowExcerpts(e.target.checked)} />{t('显示摘录')}
          </label>
        )}
        <div className="spacer" />
        <button onClick={() => onInsert(toMarkdown())} title={t('把表格以 Markdown 插入到右侧当前文档')}>{t('插入写作')}</button>
        <button onClick={() => navigator.clipboard.writeText(toMarkdown())}>{t('复制 MD')}</button>
        <button onClick={() => downloadBlob(new Blob([toCSV()], { type: 'text/csv' }), `${topic.name}-${t('对照表')}.csv`)}>{t('导出 CSV')}</button>
      </div>
      {!items.length ? (
        <div className="muted small pad">{t('主题库还没有内容。在阅读器中选中句子 →「加入主题库」，或把文献拖到左侧主题库。')}</div>
      ) : mode === 'matrix' ? (
        <div className="tt-scroll">
          <table className="grid matrix">
            <thead>
              <tr>
                <th>{t('文献')}</th>
                {allLabels.map((l) => <th key={l} className="vert"><span>{l}</span></th>)}
                <th>{t('摘录')}</th>
              </tr>
            </thead>
            <tbody>
              {matrixPapers.map((p) => (
                <tr key={p.id}>
                  <td className="link" onClick={() => p.hasFile && openPaper(p.id)} title={p.title}>{cite(p)}</td>
                  {allLabels.map((l) => {
                    const n = items.filter((i) => i.paperId === p.id && i.labels.includes(l)).length;
                    return <td key={l} className="ctr">{n ? <span className="mdot" title={t('{n} 条摘录', { n })}>{n > 1 ? n : '●'}</span> : ''}</td>;
                  })}
                  <td className="ctr">{items.filter((i) => i.paperId === p.id).length}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!allLabels.length && <div className="muted small pad">{t('给摘录添加标注后，这里会显示每篇文献涉及的主题。')}</div>}
        </div>
      ) : (
        <div className="tt-scroll">
          <table className="grid">
            <thead>
              <tr>
                {mode === 'catlabel' ? (<><th style={{ width: 120 }}>{t('分类')}</th><th style={{ width: 160 }}>{t('标注主题')}</th></>) : (<><th style={{ width: 160 }}>{t('标注主题')}</th><th style={{ width: 140 }}>{t('所属分类')}</th></>)}
                <th style={{ width: 56 }}>{t('摘录')}</th>
                <th>{t('引用文献')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  {mode === 'catlabel' ? (
                    <>
                      {spans[i] > 0 && (
                        <td rowSpan={spans[i]} className="cat-cell">
                          <span className="cat-dot" style={{ background: markInk(r.category!.color) }} />
                          {r.category!.name}
                        </td>
                      )}
                      <td className={r.label === NO_LABEL ? 'muted' : 'bold'}>{lbl(r.label)}</td>
                    </>
                  ) : (
                    <>
                      <td className={r.label === NO_LABEL ? 'muted' : 'bold'}>{lbl(r.label)}</td>
                      <td>{r.categories.join(t('、'))}</td>
                    </>
                  )}
                  <td className="ctr">{r.items.length}</td>
                  <td>
                    <div className="cites">
                      {r.papers.map((p) => (
                        <span key={p.id} className="cite-chip" title={p.title} onClick={() => p.hasFile && openPaper(p.id)}>
                          {cite(p)}
                        </span>
                      ))}
                    </div>
                    {showExcerpts && (
                      <ul className="tt-excerpts">
                        {r.items.filter((it) => it.type === 'excerpt').map((it) => {
                          const p = paperMap.get(it.paperId);
                          return (
                            <li key={it.id} onClick={() => p && openPaper(p.id, it.page, it.annotationId)}>
                              “{it.text}” <span className="muted">({p ? cite(p) : '?'}{it.page ? `, p.${it.page}` : ''})</span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
