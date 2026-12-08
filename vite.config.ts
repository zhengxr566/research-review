import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './', // relative paths: works on GitHub Pages (/repo/) and in the desktop app
  plugins: [react()],
  server: { port: 5178 },
});
