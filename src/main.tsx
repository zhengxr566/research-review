import React from 'react';
import ReactDOM from 'react-dom/client';
import 'pdfjs-dist/web/pdf_viewer.css';
// Inter for Latin letters and digits (bundled, works offline); Japanese and Chinese fall through to the system fonts
import '@fontsource-variable/inter/wght.css';
import './styles.css';
import App from './App';
import { t, useLang } from './i18n';
import { initStorage } from './lib/storage';

function Root() {
  const lang = useLang((s) => s.lang);
  return <App key={lang} />;
}

// Dropping a file outside a drop zone must not navigate away (desktop app & browser)
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

const rootEl = document.getElementById('root')!;
const showBoot = (msg: string) => (rootEl.innerHTML = `<div class="boot">${msg}</div>`);

initStorage((stage) => {
  if (stage === 'migrate') showBoot(t('正在把数据迁移到本地文献库文件夹…'));
  if (stage === 'download') showBoot(t('正在从 GitHub 下载数据…'));
})
  .catch((e) => {
    console.error(e);
    alert(t('无法读取数据：') + (e?.message ?? e));
  })
  .finally(() => {
    rootEl.innerHTML = '';
    ReactDOM.createRoot(rootEl).render(
      <React.StrictMode>
        <Root />
      </React.StrictMode>,
    );
  });
