import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

// Only the two packages with native files stay outside the bundle.
const external = [/^electron(\/|$)/, /^node:/, /^@powersync\/node/, 'better-sqlite3-multiple-ciphers'];

export default defineConfig({
  main: {
    build: {
      externalizeDeps: false,
      rollupOptions: {
        external,
        input: { index: 'src/main/index.ts', worker: '../../packages/shop-core/dist/worker.js' },
        output: { format: 'es', entryFileNames: '[name].js' },
      },
    },
  },
  // A sandboxed preload script must be CommonJS.
  preload: { build: { externalizeDeps: false, rollupOptions: { external: ['electron'], input: { index: 'src/preload/index.ts' }, output: { format: 'cjs', entryFileNames: '[name].cjs' } } } },
  renderer: { root: 'src/renderer', plugins: [react()], build: { rollupOptions: { input: 'src/renderer/index.html' } } },
});
