import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

// 实机预览：接真实主进程逻辑（host.js 提供 HTTP + SSE），不 mock 数据。
export default defineConfig({
  root: '.',
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist/preview',
    emptyOutDir: false,
    rollupOptions: {
      input: {
        live: path.resolve(__dirname, 'live.html'),
        preview: path.resolve(__dirname, 'preview.html'),
      },
    },
  },
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'src/shared'),
    },
  },
});
