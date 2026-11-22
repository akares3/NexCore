import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const currentDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.resolve(currentDir, 'client'),
  base: '/',
  plugins: [react()],
  build: {
    outDir: path.resolve(currentDir, 'dist/public'),
    emptyOutDir: true,
    sourcemap: false,
  },
});
