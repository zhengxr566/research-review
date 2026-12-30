// Electron main process for ResearchReview
// All user data lives in a local "library folder" (default: Documents/ResearchReview):
//   data/<table>/<id>.json   one file per record (papers, annotations, topics, ...)
//   pdfs/<paperId>.pdf       the PDF files
//   library.json             format marker
// The renderer's IndexedDB is only a cache that is rebuilt from this folder at startup.
const { app, BrowserWindow, Menu, protocol, shell, dialog, net, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { pathToFileURL } = require('node:url');

const APP_NAME = 'ResearchReview';
app.setName(APP_NAME);

// ---------- config (stored in AppData, small) ----------
const configFile = path.join(app.getPath('appData'), `${APP_NAME}-config.json`);
function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(configFile, 'utf8'));
  } catch {
    return {};
  }
}
function writeConfig(c) {
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  fs.writeFileSync(configFile, JSON.stringify(c, null, 2));
}
const config = readConfig();

// ---------- UI language for menus & dialogs (follows the app's setting) ----------
const JA = {
  '取消': 'キャンセル',
  '关于': 'このアプリについて',
  '文献阅读与主题整理工具': '文献リーダー & テーマ整理ツール',
  '文献库文件夹：': 'ライブラリフォルダ：',
  '文件': 'ファイル',
  '打开文献库文件夹': 'ライブラリフォルダを開く',
  '更改文献库文件夹…': 'ライブラリフォルダを変更…',
  '选择文献库文件夹': 'ライブラリフォルダを選択',
  '更改文献库文件夹': 'ライブラリフォルダを変更',
  '把文献库切换到：': 'ライブラリを次に切り替えます：',
  '这个文件夹里已经有一个文献库，将直接打开它。当前文献库保持不变。': 'このフォルダにはすでにライブラリがあるため、そのまま開きます。現在のライブラリはそのまま残ります。',
  '复制当前文献库过去': '現在のライブラリをコピー',
  '新建空文献库': '空のライブラリを作成',
  '选择「复制」会把当前所有文献、PDF、主题库复制到新文件夹（原文件夹保留不动）。': '「コピー」を選ぶと、現在の文献・PDF・テーマをすべて新しいフォルダにコピーします（元のフォルダはそのまま残ります）。',
  '打开': '開く',
  '无法使用该文件夹': 'このフォルダは使用できません',
  '退出': '終了',
  '编辑': '編集',
  '撤销': '元に戻す',
  '重做': 'やり直す',
  '剪切': '切り取り',
  '复制': 'コピー',
  '粘贴': '貼り付け',
  '全选': 'すべて選択',
  '视图': '表示',
  '重新加载': '再読み込み',
  '开发者工具': '開発者ツール',
  '界面实际大小': '実際のサイズ',
  '界面放大': '拡大',
  '界面缩小': '縮小',
  '全屏': '全画面表示',
  '帮助': 'ヘルプ',
  '关于 ResearchReview': 'ResearchReview について',
};
let uiLang = config.lang === 'ja' ? 'ja' : 'zh';
function L(s, vars) {
  let out = uiLang === 'ja' && JA[s] ? JA[s] : s;
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return out;
}

// ---------- library folder ----------
const TABLES = ['papers', 'collections', 'annotations', 'topicFolders', 'topics', 'topicItems', 'topicDocs', 'recommendations', 'questions', 'questionLinks', 'questionNets', 'boardCards', 'boardEdges', 'cards', 'cardLinks', 'cardTypes', 'ocrPages', 'netFolders', 'cardImages', 'sheets', 'sheetRows'];
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function defaultLibraryDir() {
  return path.join(app.getPath('documents'), APP_NAME);
}
let libraryDir = config.libraryDir || defaultLibraryDir();

function ensureLibrary(dir) {
  fs.mkdirSync(path.join(dir, 'pdfs'), { recursive: true });
  for (const t of TABLES) fs.mkdirSync(path.join(dir, 'data', t), { recursive: true });
  const marker = path.join(dir, 'library.json');
  if (!fs.existsSync(marker)) fs.writeFileSync(marker, JSON.stringify({ app: APP_NAME, format: 1, createdAt: new Date().toISOString() }, null, 2));
}
function isLibrary(dir) {
  return fs.existsSync(path.join(dir, 'library.json'));
}
function checkTable(t) {
  if (!TABLES.includes(t)) throw new Error('bad table');
}
function checkId(id) {
  if (!ID_RE.test(String(id))) throw new Error('bad id');
}
async function atomicWrite(file, data) {
  const tmp = file + '.tmp';
  await fsp.writeFile(tmp, data);
  await fsp.rename(tmp, file);
}

ipcMain.handle('lib:info', () => ({ dir: libraryDir }));

// sizes of the stored PDFs and the free space on the library's disk (for the storage overview)
ipcMain.handle('lib:usage', async () => {
  const dir = path.join(libraryDir, 'pdfs');
  const sizes = {};
  for (const n of await fsp.readdir(dir).catch(() => [])) {
    if (!n.endsWith('.pdf')) continue;
    try {
      sizes[n.slice(0, -4)] = (await fsp.stat(path.join(dir, n))).size;
    } catch {
      /* removed meanwhile */
    }
  }
  let free = null;
  let total = null;
  try {
    const s = await fsp.statfs(libraryDir);
    free = s.bavail * s.bsize;
    total = s.blocks * s.bsize;
  } catch {
    /* not available on this system */
  }
  return { sizes, free, total };
});

ipcMain.handle('lib:loadAll', async () => {
  ensureLibrary(libraryDir);
  const out = {};
  for (const t of TABLES) {
    const dir = path.join(libraryDir, 'data', t);
    const names = (await fsp.readdir(dir)).filter((n) => n.endsWith('.json'));
    const rows = [];
    for (const n of names) {
      try {
        rows.push(JSON.parse(await fsp.readFile(path.join(dir, n), 'utf8')));
      } catch (e) {
        console.error('skip unreadable record', t, n, e.message);
      }
    }
    out[t] = rows;
  }
  out.pdfs = (await fsp.readdir(path.join(libraryDir, 'pdfs'))).filter((n) => n.endsWith('.pdf')).map((n) => n.slice(0, -4));
  return out;
});

// ops: [{ table, id, data }]  data === null → delete
ipcMain.handle('lib:apply', async (_e, ops) => {
  for (const op of ops) {
    checkTable(op.table);
    checkId(op.id);
    const file = path.join(libraryDir, 'data', op.table, op.id + '.json');
    if (op.data === null) await fsp.rm(file, { force: true });
    else await atomicWrite(file, JSON.stringify(op.data, null, 1));
  }
  return true;
});

ipcMain.handle('lib:readPdf', async (_e, id) => {
  checkId(id);
  try {
    return await fsp.readFile(path.join(libraryDir, 'pdfs', id + '.pdf'));
  } catch {
    return null;
  }
});
ipcMain.handle('lib:writePdf', async (_e, id, bytes) => {
  checkId(id);
  await atomicWrite(path.join(libraryDir, 'pdfs', id + '.pdf'), Buffer.from(bytes));
  return true;
});
ipcMain.handle('lib:deletePdf', async (_e, id) => {
  checkId(id);
  await fsp.rm(path.join(libraryDir, 'pdfs', id + '.pdf'), { force: true });
  return true;
});
ipcMain.handle('lib:showPdf', (_e, id) => {
  checkId(id);
  shell.showItemInFolder(path.join(libraryDir, 'pdfs', id + '.pdf'));
});
ipcMain.handle('lib:openDir', () => shell.openPath(libraryDir));
ipcMain.handle('lib:changeDir', () => changeLibraryFolder());

async function changeLibraryFolder() {
  const r = await dialog.showOpenDialog(win, {
    title: L('选择文献库文件夹'),
    defaultPath: libraryDir,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return false;
  const target = r.filePaths[0];
  if (path.resolve(target) === path.resolve(libraryDir)) return false;
  try {
    if (isLibrary(target)) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        buttons: [L('打开'), L('取消')],
        cancelId: 1,
        title: L('更改文献库文件夹'),
        message: `${L('把文献库切换到：')}\n${target}`,
        detail: L('这个文件夹里已经有一个文献库，将直接打开它。当前文献库保持不变。'),
      });
      if (response !== 0) return false;
    } else {
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        buttons: [L('复制当前文献库过去'), L('新建空文献库'), L('取消')],
        defaultId: 0,
        cancelId: 2,
        title: L('更改文献库文件夹'),
        message: `${L('把文献库切换到：')}\n${target}`,
        detail: L('选择「复制」会把当前所有文献、PDF、主题库复制到新文件夹（原文件夹保留不动）。'),
      });
      if (response === 2) return false;
      if (response === 0) {
        for (const sub of ['data', 'pdfs', 'library.json']) {
          const src = path.join(libraryDir, sub);
          if (fs.existsSync(src)) fs.cpSync(src, path.join(target, sub), { recursive: true });
        }
      }
      ensureLibrary(target);
    }
  } catch (e) {
    dialog.showErrorBox(L('无法使用该文件夹'), String(e.message || e));
    return false;
  }
  libraryDir = target;
  const c = readConfig();
  c.libraryDir = target;
  writeConfig(c);
  buildMenu();
  win?.webContents.reload(); // renderer rebuilds its cache from the new folder
  return true;
}

// ---------- single instance ----------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

// ---------- app:// protocol serving the built UI ----------
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

const DIST = path.join(__dirname, '..', 'dist');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

function registerAppProtocol() {
  protocol.handle('app', async (req) => {
    const url = new URL(req.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(DIST, rel));
    if (!file.startsWith(DIST)) return new Response('Forbidden', { status: 403 });
    if (!fs.existsSync(file)) return new Response('Not found', { status: 404 });
    const res = await net.fetch(pathToFileURL(file).toString());
    const type = MIME[path.extname(file).toLowerCase()];
    return new Response(res.body, { status: 200, headers: type ? { 'Content-Type': type } : {} });
  });
}

// ---------- window ----------
let win = null;
const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
  } catch {
    return { width: 1400, height: 900 };
  }
}
function saveState() {
  if (!win) return;
  const b = win.getNormalBounds();
  try {
    fs.writeFileSync(stateFile(), JSON.stringify({ ...b, maximized: win.isMaximized() }));
  } catch {
    /* ignore */
  }
}

let allowClose = false;
ipcMain.on('lib:flushed', () => {
  allowClose = true;
  win?.close();
});

function createWindow() {
  const st = loadState();
  win = new BrowserWindow({
    x: st.x,
    y: st.y,
    width: st.width || 1400,
    height: st.height || 900,
    minWidth: 900,
    minHeight: 600,
    title: APP_NAME,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    backgroundColor: '#f7f7f8',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });
  if (st.maximized) win.maximize();
  win.once('ready-to-show', () => {
    win.show();
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  // let the page write any pending changes to disk before the window closes
  win.on('close', (e) => {
    saveState();
    if (allowClose) return;
    e.preventDefault();
    win.webContents.send('lib:flush');
    setTimeout(() => {
      allowClose = true;
      win?.close();
    }, 4000);
  });
  win.on('closed', () => (win = null));

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  win.loadURL(devUrl || 'app://bundle/index.html');

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    const ok = url.startsWith('app://bundle/') || (devUrl && url.startsWith(devUrl));
    if (!ok) {
      e.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });
}

// ---------- menu ----------
function buildMenu() {
  const template = [
    {
      label: L('文件'),
      submenu: [
        { label: L('打开文献库文件夹'), click: () => shell.openPath(libraryDir) },
        { label: L('更改文献库文件夹…'), click: changeLibraryFolder },
        { type: 'separator' },
        { role: 'quit', label: L('退出') },
      ],
    },
    {
      label: L('编辑'),
      submenu: [
        { role: 'undo', label: L('撤销') },
        { role: 'redo', label: L('重做') },
        { type: 'separator' },
        { role: 'cut', label: L('剪切') },
        { role: 'copy', label: L('复制') },
        { role: 'paste', label: L('粘贴') },
        { role: 'selectAll', label: L('全选') },
      ],
    },
    {
      label: L('视图'),
      submenu: [
        { role: 'reload', label: L('重新加载') },
        { role: 'toggleDevTools', label: L('开发者工具') },
        { type: 'separator' },
        { role: 'resetZoom', label: L('界面实际大小') },
        { role: 'zoomIn', label: L('界面放大') },
        { role: 'zoomOut', label: L('界面缩小') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: L('全屏') },
      ],
    },
    {
      label: L('帮助'),
      submenu: [
        {
          label: L('关于 ResearchReview'),
          click: () =>
            dialog.showMessageBox(win, {
              title: L('关于'),
              message: `ResearchReview ${app.getVersion()}`,
              detail: `${L('文献阅读与主题整理工具')}\n\n${L('文献库文件夹：')}\n${libraryDir}`,
              icon: path.join(__dirname, '..', 'build', 'icon.png'),
            }),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

ipcMain.on('set-lang', (_e, lang) => {
  const l = lang === 'ja' ? 'ja' : 'zh';
  if (l === uiLang) return;
  uiLang = l;
  const c = readConfig();
  c.lang = l;
  writeConfig(c);
  buildMenu();
});

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.whenReady().then(() => {
  if (!gotLock) return;
  try {
    ensureLibrary(libraryDir);
  } catch (e) {
    dialog.showErrorBox(L('无法使用该文件夹'), `${libraryDir}\n${e.message}`);
    libraryDir = defaultLibraryDir();
    ensureLibrary(libraryDir);
  }
  registerAppProtocol();
  buildMenu();
  createWindow();
});

app.on('window-all-closed', () => app.quit());
