/**
 * Beginner's tour: a few steps over the real interface. Each step switches to the right view, dims the screen
 * around one element (found by its data-tour attribute) and explains it in a bubble. "Next" moves on; nothing has
 * to be done in the app. When an element is not on screen (narrow window, sidebar hidden) the bubble is centred.
 */
import { useEffect, useLayoutEffect, useState } from 'react';
import { create } from 'zustand';
import { useStore, type MainView } from '../store';
import { t } from '../i18n';

export const useTour = create<{ open: boolean }>(() => ({ open: false }));
export const startTour = () => useTour.setState({ open: true });
const finishTour = () => (localStorage.setItem('rr.tourDone', '1'), useTour.setState({ open: false }));

interface Step {
  title: string;
  body: string;
  target?: string; // data-tour name
  view?: MainView;
}

const library: MainView = { kind: 'library', filter: { kind: 'all' } };
const STEPS = (): Step[] => [
  { title: t('欢迎使用 ResearchReview'), body: t('这是一个收集文献、阅读 PDF、用卡片整理思路的工具。接下来用几步介绍主要功能，随时可以跳过。') },
  { title: t('添加文献'), body: t('点这里添加 PDF，也可以直接把 PDF 拖进窗口。标题、作者、年份会自动读取；有 DOI 时可以从 CrossRef 补全。没有 PDF 的文献可以「手动录入」。'), target: 'add-pdf', view: library },
  { title: t('阅读和摘录'), body: t('双击文献打开 PDF。选中文字可以高亮、批注、加入主题库，或「加入卡片」放进卡片网络。扫描版 PDF 先点「识别文字」。'), target: 'library', view: library },
  { title: t('推荐文献'), body: t('选一个文献集（或全部文献），点「获取推荐」，会从 OpenAlex 找出最相关和最新的论文。看中的点「加入文献库」，不需要的点「不感兴趣」。在文献集上右键也可以「推荐相关论文」。'), target: 'recommend', view: { kind: 'recommend', scope: 'all' } },
  { title: t('卡片网络'), body: t('左栏「研究主题」里放卡片网络（白板）、整理表和主题库，同一个主题的可以放在一起。「サンプル」是示例网络，用到了所有要素，可以随意修改或删除。'), target: 'nets', view: { kind: 'questions' } },
  { title: t('新建卡片和连线'), body: t('四种卡片：主题、知识、注释、引文。点按钮再点白板放下，或者双击空白处。拖卡片边上的圆点连线；双击编辑，标题后按 Enter 接着写条目。'), target: 'board-tools', view: { kind: 'questions' } },
  { title: t('操作说明'), body: t('忘了怎么操作时，点白板右下角的「?」。'), target: 'board-help', view: { kind: 'questions' } },
  { title: t('保存和同步'), body: t('数据自动保存在本机。在这里设置 GitHub 同步后，几台设备可以共用同一份数据；按 Ctrl+S 立即同步。新手指引也可以从这个菜单重新打开。'), target: 'sync' },
];

export default function Tour() {
  const open = useTour((s) => s.open);
  const setView = useStore((s) => s.setView);
  const [i, setI] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const steps = STEPS();
  const step = steps[i];

  useEffect(() => {
    if (open) setI(0);
  }, [open]);
  useEffect(() => {
    if (open && step?.view) setView(step.view);
  }, [open, i]); // eslint-disable-line react-hooks/exhaustive-deps

  // follow the target element (it may appear after the view changes, or move when the window is resized)
  useLayoutEffect(() => {
    if (!open || !step?.target) return setRect(null);
    const find = () => {
      const el = document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`);
      const r = el?.getBoundingClientRect();
      setRect(r && r.width > 0 && r.height > 0 ? r : null);
    };
    find();
    const timer = window.setInterval(find, 250);
    return () => window.clearInterval(timer);
  }, [open, i, step?.target]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Escape') finishTour();
      else if (e.key === 'ArrowRight' || e.key === 'Enter') (e.preventDefault(), i < steps.length - 1 ? setI(i + 1) : finishTour());
      else if (e.key === 'ArrowLeft' && i > 0) setI(i - 1);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, i, steps.length]);

  if (!open || !step) return null;
  const pad = 6;
  const W = 340;
  let bubble: React.CSSProperties;
  if (rect) {
    const below = rect.bottom + pad + 14;
    const fitsBelow = below + 200 < window.innerHeight;
    const left = Math.min(Math.max(12, rect.left + rect.width / 2 - W / 2), window.innerWidth - W - 12);
    // a target taller than the screen's half (the library, the board): put the bubble inside it, near its top
    if (rect.height > window.innerHeight * 0.5) bubble = { left, top: Math.max(12, rect.top + 60) };
    else bubble = fitsBelow ? { left, top: below } : { left, bottom: window.innerHeight - rect.top + pad + 14 };
  } else bubble = { left: '50%', top: '50%', transform: 'translate(-50%, -50%)' };
  const last = i === steps.length - 1;
  return (
    <div className="tour" onPointerDown={(e) => e.stopPropagation()}>
      {rect ? (
        <div className="tour-spot" style={{ left: rect.left - pad, top: rect.top - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 }} />
      ) : (
        <div className="tour-dim" />
      )}
      <div className="tour-bubble" style={{ ...bubble, width: W }}>
        <div className="tour-step">{i + 1} / {steps.length}</div>
        <h3>{step.title}</h3>
        <p>{step.body}</p>
        <div className="tour-actions">
          <button className="ghost" onClick={finishTour}>{t('跳过')}</button>
          <span className="spacer" />
          {i > 0 && <button onClick={() => setI(i - 1)}>{t('上一步')}</button>}
          <button className="primary" autoFocus onClick={() => (last ? finishTour() : setI(i + 1))}>{last ? t('开始使用') : t('下一步')}</button>
        </div>
      </div>
    </div>
  );
}
