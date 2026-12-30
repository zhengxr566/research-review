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

export interface JumpTarget {
  paperId: string;
  page: number;
  annotationId?: string;
  nonce: number;
}

interface State {
  view: MainView;
  tabs: string[]; // open paper ids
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

export const useStore = create<State>((set) => ({
  view: { kind: 'library', filter: { kind: 'all' } },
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
  setQNet: (qNet) => (localStorage.setItem('rr.qNet', qNet), set({ qNet })),
  setView: (view) => set({ view, activeTab: 'main' }),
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
      const activeTab = s.activeTab === id ? tabs[Math.max(0, idx - 1)] ?? 'main' : s.activeTab;
      return { tabs, activeTab };
    }),
  setActiveTab: (activeTab) => set({ activeTab }),
  setSelected: (selectedPaperIds) => set({ selectedPaperIds }),
  setStatus: (status) => set({ status }),
}));

// ---- simple promise-based dialogs ----
export interface DialogField {
  key: string;
  label: string;
  value?: string;
  type?: 'text' | 'textarea' | 'select' | 'checkbox';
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
export async function confirmDialog(title: string, message: string, okText = t('删除')) {
  const r = await new Promise<Record<string, string> | null>((resolve) =>
    useDialog.getState().open({ title, message, okText, danger: true, resolve }),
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
