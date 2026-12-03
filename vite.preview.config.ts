import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

// 预览用配置：把 preview.html 当作入口，在浏览器里跑界面（mock 掉 Electron API）。
// 真正的桌面应用用 vite.config.ts + electron。
export default defineConfig({
  root: '.',
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist/preview',
    emptyOutDir: true,
    rollupOptions: {
      input: path.resolve(__dirname, 'preview.html'),
    },
  },
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'src/shared'),
    },
  },
  server: {
    port: 5274,
  },
});
