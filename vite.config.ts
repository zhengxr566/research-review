import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { cpSync, existsSync } from 'node:fs';

// pdf.js needs its character maps (CJK fonts such as Japanese and Chinese PDFs) and standard fonts
// at run time: copy them from pdfjs-dist into public/pdfjs so they ship with the app (not committed)
for (const dir of ['cmaps', 'standard_fonts']) {
  const from = `node_modules/pdfjs-dist/${dir}`;
  if (existsSync(from)) cpSync(from, `public/pdfjs/${dir}`, { recursive: true });
}
// the text recogniser (OCR) runs from files served with the app: its worker and the two LSTM cores (with and without SIMD)
for (const [from, name] of [
  ['node_modules/tesseract.js/dist/worker.min.js', 'worker.min.js'],
  ['node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js', 'tesseract-core-lstm.wasm.js'],
  ['node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js'],
]) {
  if (existsSync(from)) cpSync(from, `public/tesseract/${name}`);
}

export default defineConfig({
  base: './', // relative paths: works on GitHub Pages (/repo/) and in the desktop app
  plugins: [react()],
  server: { port: 5178 },
});
