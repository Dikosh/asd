import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': 'http://localhost:3000' } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 900,
    // библиотеки меняются редко — отдельными файлами они остаются в памяти браузера между обновлениями сайта
    rollupOptions: { output: { manualChunks: { react: ['react', 'react-dom', 'react-router-dom'], map: ['leaflet'] } } },
  },
});
