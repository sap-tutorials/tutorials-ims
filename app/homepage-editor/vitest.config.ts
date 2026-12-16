import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  resolve: {
    dedupe: ['zod'],
    alias: {
      '@tutorials/homepage-layout': fileURLToPath(
        new URL('../../packages/homepage-layout', import.meta.url),
      ),
      '@portal-css': fileURLToPath(new URL('../../hugo/assets/css', import.meta.url)),
      zod: fileURLToPath(new URL('./node_modules/zod', import.meta.url)),
    },
  },
  test: {
    globals: true,
    environment: 'happy-dom',
    include: ['src/**/__tests__/**/*.test.{ts,tsx}'],
    testTimeout: 15_000,
  },
});
