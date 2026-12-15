import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  resolve: {
    dedupe: ['n3'],
    alias: {
      '@tutorials/ontology': fileURLToPath(new URL('../../packages/ontology', import.meta.url)),
      n3: fileURLToPath(new URL('./node_modules/n3', import.meta.url)),
    },
  },
  test: {
    globals: true,
    environment: 'happy-dom',
    include: ['src/**/__tests__/**/*.test.{ts,tsx}'],
    testTimeout: 15_000,
  },
});
