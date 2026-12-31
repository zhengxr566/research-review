/** Minimal 24×24 line icons (1.75 stroke) */
const P: Record<string, JSX.Element> = {
  library: (<><path d="M4 4v16" /><path d="M8 4v16" /><path d="m12 5 4-1 4 15-4 1z" /></>),
  clock: (<><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>),
  star: <path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z" />,
  starFill: <path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z" fill="currentColor" />,
  inbox: (<><path d="M3.5 13.5 6 5h12l2.5 8.5V19H3.5z" /><path d="M3.5 13.5H9l1 2h4l1-2h5.5" /></>),
  folder: <path d="M3.5 6.5a1 1 0 0 1 1-1h4.6l2 2h8.4a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1z" />,
  folderOpen: (<><path d="M3.5 17.5v-11a1 1 0 0 1 1-1h4.6l2 2h7.4a1 1 0 0 1 1 1v2" /><path d="M3.5 17.5 6 11h15l-2.5 6.5z" /></>),
  folderPlus: (<><path d="M3.5 6.5a1 1 0 0 1 1-1h4.6l2 2h8.4a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1z" /><path d="M12 10.5v5M9.5 13h5" /></>),
  layers: (<><path d="m12 3.5 8.5 4.5-8.5 4.5L3.5 8z" /><path d="m3.5 12 8.5 4.5 8.5-4.5" /><path d="m3.5 16 8.5 4.5 8.5-4.5" /></>),
  tag: (<><path d="M3.5 12V4.5a1 1 0 0 1 1-1H12l8.5 8.5-8.5 8.5z" /><circle cx="8" cy="8" r="1.2" /></>),
  undo: (<><path d="M8.5 5 4.5 9l4 4" /><path d="M4.5 9H14a5 5 0 0 1 0 10H9" /></>),
  resize: (<><path d="M13.5 4.5h6v6" /><path d="M10.5 19.5h-6v-6" /><path d="M19.5 4.5 13 11M4.5 19.5 11 13" /></>),
  trash: (<><path d="M4.5 7h15M9.5 7V4.5h5V7" /><path d="m6.5 7 .8 12.5h9.4L17.5 7" /></>),
  bucket: (<><path d="m11 4.5 7.5 7.5-6.3 6.3a1.4 1.4 0 0 1-2 0l-5.5-5.5a1.4 1.4 0 0 1 0-2z" /><path d="M5 12h13" /><path d="M20 15.5c1 1.5 1.4 2.200 1.400 2.900a1.400 1.400 0 0 1-2.800 0c0-.7.4-1.400 1.400-2.900z" /></>),
  alignLeft: <path d="M4.500 6.500h15M4.500 12h9M4.500 17.500h12" />,
  alignCenter: <path d="M4.500 6.500h15M7.500 12h9M6 17.500h12" />,
  alignRight: <path d="M4.500 6.500h15M10.500 12h9M7.500 17.500h12" />,
  clearFormat: (<><path d="M7 5.500h11M12.500 5.500 10.500 14M8 18.500h4.500" /><path d="m15 14.500 5 5M20 14.500l-5 5" /></>),
  keyboard: (<><rect x="3.500" y="6.500" width="17" height="11" rx="1.500" /><path d="M7 10h.01M10.300 10h.01M13.700 10h.01M17 10h.01M8 14h8" /></>),
  filter: <path d="M4 5h16l-6.2 7.4V19l-3.6-2v-4.6z" />,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  chevronRight: <path d="m9.5 6 6 6-6 6" />,
  chevronLeft: <path d="m14.5 6-6 6 6 6" />,
  grid: (<><rect x="4.5" y="4.5" width="6" height="6" rx="1.2" /><rect x="13.5" y="4.5" width="6" height="6" rx="1.2" /><rect x="4.5" y="13.5" width="6" height="6" rx="1.2" /><rect x="13.5" y="13.5" width="6" height="6" rx="1.2" /></>),
  menu: (<><path d="M4 7h16" /><path d="M4 12h16" /><path d="M4 17h16" /></>),
  chevronDown: <path d="m6 9.5 6 6 6-6" />,
  file: (<><path d="M6 3.5h8l4 4v13H6z" /><path d="M14 3.5v4h4" /></>),
  fileText: (<><path d="M6 3.5h8l4 4v13H6z" /><path d="M14 3.5v4h4M9 12h6M9 15.5h6" /></>),
  paperclip: <path d="m19 11.5-7.3 7.3a4.2 4.2 0 0 1-6-6L13 5.5a2.8 2.8 0 0 1 4 4l-7.2 7.2a1.4 1.4 0 0 1-2-2L14.5 8" />,
  note: (<><path d="M4.5 4.5h15v10l-5 5h-10z" /><path d="M14.5 19.5v-5h5" /></>),
  list: <path d="M8 6.5h12M8 12h12M8 17.5h12M4 6.5h.01M4 12h.01M4 17.5h.01" />,
  refresh: (<><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" /><path d="M19.5 4v4h-4" /></>),
  grip: (<><circle cx="9" cy="6" r="1" /><circle cx="15" cy="6" r="1" /><circle cx="9" cy="12" r="1" /><circle cx="15" cy="12" r="1" /><circle cx="9" cy="18" r="1" /><circle cx="15" cy="18" r="1" /></>),
  table: (<><rect x="3.5" y="4.5" width="17" height="15" rx="1.5" /><path d="M3.5 9.5h17M3.5 14.5h17M9.5 9.5v10" /></>),
  pen: <path d="M15.5 4.5 19.5 8.5 8.5 19.5h-4v-4z" />,
  memo: (<><rect x="5" y="3.5" width="14" height="17" rx="1.5" /><path d="M8.5 8h7M8.5 11.5h7M8.5 15h4" /></>),
  search: (<><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4.4-4.4" /></>),
  more: (<><circle cx="6" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="18" cy="12" r="1" /></>),
  settings: (<><circle cx="12" cy="12" r="3" /><path d="M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M6 6l1.4 1.4M16.6 16.6 18 18M6 18l1.4-1.4M16.6 7.4 18 6" /></>),
  sidebarLeft: (<><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M9.5 4.5v15" /></>),
  splitRows: (<><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M3.5 12h17" /></>),
  sidebarRight: (<><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M14.5 4.5v15" /></>),
  network: (<><circle cx="12" cy="5.5" r="2.2" /><circle cx="5.5" cy="18" r="2.2" /><circle cx="18.5" cy="18" r="2.2" /><path d="M10.9 7.4 6.6 16M13.1 7.4l4.3 8.6M7.7 18h8.6" /></>),
  globe: (<><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.4 2.4 3.6 5.2 3.6 8.5s-1.2 6.1-3.6 8.5c-2.4-2.4-3.6-5.2-3.6-8.5s1.2-6.1 3.6-8.5z" /></>),
  sparkle: (<><path d="M12 3.5c.6 4.2 2.3 5.9 6.5 6.5-4.2.6-5.9 2.3-6.5 6.5-.6-4.2-2.3-5.9-6.5-6.5 4.2-.6 5.9-2.3 6.5-6.5z" /><path d="M18.5 15.5c.2 1.6.9 2.3 2.5 2.5-1.6.2-2.3.9-2.5 2.5-.2-1.6-.9-2.3-2.5-2.5 1.6-.2 2.3-.9 2.5-2.5z" /></>),
  external: (<><path d="M13.5 4.5h6v6" /><path d="m19.5 4.5-8 8" /><path d="M17.5 13.5v5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1h5" /></>),
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  book: (<><path d="M12 6.5c-2-1.5-5-2-8-1.5v13c3-.5 6 0 8 1.5 2-1.5 5-2 8-1.5V5c-3-.5-6 0-8 1.5z" /><path d="M12 6.5v13" /></>),
  download: (<><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5" /><path d="M4.5 19.5h15" /></>),
  upload: (<><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5" /><path d="M4.5 19.5h15" /></>),
};

export type IconName = keyof typeof P;

export default function Icon({ name, size = 16, className = '' }: { name: IconName | string; size?: number; className?: string }) {
  return (
    <svg
      className={'icon ' + className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {P[name] ?? null}
    </svg>
  );
}
