import { create } from 'zustand';
import { t } from './i18n';

export type LibraryFilter =
  | { kind: 'all' }
  | { kind: 'recent' }
  | { kind: 'favorites' }
  | { kind: 'unsorted' }
  | { kind: 'collection'; id: string }
  | { kind: 'tag'; tag: string };

export type MainView = { kind: 'library'; filter: LibraryFilter } | { kind: 'topic'; topicId: string } | { kind: 'recommend'; scope: string } | { kind: 'questions'; focus?: string; nonce?: number; dataset?: boolean } | { kind: 'sheet'; id: string };

/** card networks, review tables and topics have a tab of their own along the top, between the open papers: 'net:…', 'sheet:…', 'topic:…' */
export const isPage = (tab: string) => /^(net|sheet|topic):/.test(tab);
/** the tab a view belongs to; null: the first tab (library, recommendations, card dataset) */
export const pageOf = (v: MainView, qNet: string) => (v.kind === 'sheet' ? 'sheet:' + v.id : v.kind === 'topic' ? 'topic:' + v.topicId : v.kind === 'questions' && !v.dataset ? 'net:' + qNet : null);

export interface JumpTarget {
  paperId: string;
  page: number;
  annotationId?: string;
  nonce: number;
}

interface State {
  view: MainView;
  home: MainView; // what the first tab shows
  tabs: string[]; // open papers (their ids) and pages (see isPage), in the order they were opened
  activeTab: 'main' | string;
  selectedPaperIds: string[];
  jump: JumpTarget | null;
  status: string;
  setView: (v: MainView) => void;
  openPaper: (id: string, page?: number, annotationId?: string) => void;
  closeTab: (id: string) => void;
  setActiveTab: (t: 'main' | string) => void;
  setSelected: (ids: string[]) => void;
  setStatus: (s: string) => void;
  qNet: string; // research-question network shown in the question view
  wide: boolean; // card view: app sidebar hidden so the whiteboard gets the whole width
  setWide: (v: boolean) => void;
  boardView: boolean; // card networks: look only, nothing on the board can be changed (remembered on this device)
  setBoardView: (v: boolean) => void;
  setQNet: (id: string) => void;
}

const withPage = (tabs: string[], page: string | null) => (page && !tabs.includes(page) ? [...tabs, page] : tabs);
/** bring a tab to the front */
const show = (s: State, tab: string): Pick<State, 'view' | 'qNet' | 'activeTab'> => {
  if (tab === 'main') return { view: s.home, qNet: s.qNet, activeTab: 'main' };
  if (!isPage(tab)) return { view: s.view, qNet: s.qNet, activeTab: tab };
  const id = tab.slice(tab.indexOf(':') + 1);
  if (pageOf(s.view, s.qNet) === tab) return { view: s.view, qNet: s.qNet, activeTab: 'main' };
  if (tab.startsWith('net:')) return localStorage.setItem('rr.qNet', id), { view: { kind: 'questions' }, qNet: id, activeTab: 'main' };
  return { view: tab.startsWith('sheet:') ? { kind: 'sheet', id } : { kind: 'topic', topicId: id }, qNet: s.qNet, activeTab: 'main' };
};

export const useStore = create<State>((set) => ({
  view: { kind: 'library', filter: { kind: 'all' } },
  home: { kind: 'library', filter: { kind: 'all' } },
  tabs: [],
  activeTab: 'main',
  selectedPaperIds: [],
  jump: null,
  status: '',
  qNet: localStorage.getItem('rr.qNet') || 'default',
  wide: false, // the left sidebar is there on every start; hiding it lasts until the app is closed
  boardView: localStorage.getItem('rr.boardView') === '1',
  setBoardView: (boardView) => (localStorage.setItem('rr.boardView', boardView ? '1' : '0'), set({ boardView })),
  setWide: (wide) => set({ wide }),
  setQNet: (qNet) => (localStorage.setItem('rr.qNet', qNet), set((s) => ({ qNet, tabs: withPage(s.tabs, pageOf(s.view, qNet)) }))),
  setView: (view) => set((s) => {
    const page = pageOf(view, s.qNet);
    return { view, activeTab: 'main', tabs: withPage(s.tabs, page), home: page ? s.home : view };
  }),
  openPaper: (id, page, annotationId) =>
    set((s) => ({
      tabs: s.tabs.includes(id) ? s.tabs : [...s.tabs, id],
      activeTab: id,
      jump: page ? { paperId: id, page, annotationId, nonce: Date.now() } : s.jump,
    })),
  closeTab: (id) =>
    set((s) => {
      const idx = s.tabs.indexOf(id);
      const tabs = s.tabs.filter((t) => t !== id);
      if (idx < 0) return s;
      const shown = isPage(id) ? pageOf(s.view, s.qNet) === id : s.activeTab === id;
      if (!shown) return { tabs };
      const next = show(s, tabs[Math.max(0, idx - 1)] ?? 'main');
      // a page behind an open paper: the paper stays in front
      return { ...next, tabs, activeTab: isPage(id) && s.activeTab !== 'main' ? s.activeTab : next.activeTab };
    }),
  setActiveTab: (tab) => set((s) => show(s, tab)),
  setSelected: (selectedPaperIds) => set({ selectedPaperIds }),
  setStatus: (status) => set({ status }),
}));

// ---- simple promise-based dialogs ----
export interface DialogField {
  key: string;
  label: string;
  value?: string;
  type?: 'text' | 'textarea' | 'select' | 'checkbox' | 'authors'; // authors: one per line
  options?: { value: string; label: string }[];
  placeholder?: string;
}
export interface DialogReq {
  title: string;
  message?: string;
  fields?: DialogField[];
  okText?: string;
  danger?: boolean;
  resolve: (v: Record<string, string> | null) => void;
}

interface DialogState {
  req: DialogReq | null;
  open: (r: DialogReq) => void;
  close: () => void;
}
export const useDialog = create<DialogState>((set) => ({
  req: null,
  open: (req) => set({ req }),
  close: () => set({ req: null }),
}));

export function askForm(title: string, fields: DialogField[], okText = t('确定'), message?: string) {
  return new Promise<Record<string, string> | null>((resolve) => useDialog.getState().open({ title, fields, okText, message, resolve }));
}
export async function askText(title: string, value = '', placeholder = '') {
  const r = await askForm(title, [{ key: 'v', label: '', value, placeholder }]);
  const v = r?.v?.trim();
  return v ? v : null;
}
export async function confirmDialog(title: string, message: string, okText = t('删除'), danger = true) {
  const r = await new Promise<Record<string, string> | null>((resolve) =>
    useDialog.getState().open({ title, message, okText, danger, resolve }),
  );
  return r !== null;
}

// ---- context menu ----
export interface MenuItem {
  label: string;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  submenu?: MenuItem[];
  swatch?: string; // a dot of this colour before the label
  divider?: boolean;
}
interface MenuState {
  menu: { x: number; y: number; items: MenuItem[] } | null;
  show: (e: { clientX: number; clientY: number; preventDefault?: () => void }, items: MenuItem[]) => void;
  hide: () => void;
}
export const useMenu = create<MenuState>((set) => ({
  menu: null,
  show: (e, items) => {
    e.preventDefault?.();
    set({ menu: { x: e.clientX, y: e.clientY, items } });
  },
  hide: () => set({ menu: null }),
}));
