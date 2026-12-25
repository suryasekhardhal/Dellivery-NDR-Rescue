import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const frontendRoot = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root: frontendRoot,
  plugins: [react()],
  build: {
    outDir: resolve(frontendRoot, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        chat: resolve(frontendRoot, 'index.html'),
        ops: resolve(frontendRoot, 'ops.html')
      }
    }
  },
  server: {
    proxy: {
      '/api': process.env.VITE_API_TARGET || 'http://127.0.0.1:3000',
      '/webhook': process.env.VITE_API_TARGET || 'http://127.0.0.1:3000'
    }
  }
});
