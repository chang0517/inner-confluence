import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const api = process.env.IC_API ?? 'http://localhost:8080';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': api,
      '/wiki': api,
      '/x': api,
      '/display': api,
      '/pages/viewpage.action': api,
    },
  },
  build: { outDir: 'dist', sourcemap: true },
});
