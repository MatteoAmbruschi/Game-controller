import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  root: resolve(import.meta.dirname, 'game'),
  publicDir: resolve(import.meta.dirname, 'game/public'),
  build: {
    outDir: resolve(import.meta.dirname, 'game/dist'),
    emptyOutDir: true,
    target: 'es2019', // compatibile con i browser delle smart TV
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'game/index.html'),
        debug: resolve(import.meta.dirname, 'game/debug.html'),
      },
    },
  },
  test: {
    root: import.meta.dirname,
    include: ['tests/**/*.test.ts'],
  },
} as any);
