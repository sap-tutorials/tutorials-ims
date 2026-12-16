import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  base: '/homepage-editor-ui/',
  plugins: [react()],
  resolve: {
    dedupe: ['zod'],
    alias: {
      '@tutorials/homepage-layout': fileURLToPath(
        new URL('../../packages/homepage-layout', import.meta.url),
      ),
      '@portal-css': fileURLToPath(new URL('../../hugo/assets/css', import.meta.url)),
      // Force packages/homepage-layout/*.js and app/homepage-editor/src/* onto
      // the exact same single zod copy.
      zod: fileURLToPath(new URL('./node_modules/zod', import.meta.url)),
    },
  },
  build: {
    outDir: 'dist',
    // Keep font/icon assets as static files rather than data: URIs so
    // AppRouter CSP (`font-src 'self'`) allows them.
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        manualChunks(id) {
          if (id.includes('node_modules')) {
            // Pin @ui5/webcomponents-base and UI5 component code into a single
            // `ui5` chunk so Theme/Boot singletons are never duplicated, while
            // keeping UI5 lazy i18n/CLDR/theme JSON chunks code-split.
            if (
              id.includes('@ui5/webcomponents') &&
              !id.includes('/generated/assets/') &&
              !id.includes('\\generated\\assets\\')
            ) {
              return 'ui5';
            }
            if (id.includes('/zod/') || id.includes('\\zod\\')) {
              return 'schema';
            }
            if (
              id.includes('@dnd-kit/') ||
              id.includes('@dnd-kit\\')
            ) {
              return 'dnd';
            }
            if (
              id.includes('/react/') ||
              id.includes('\\react\\') ||
              id.includes('/react-dom/') ||
              id.includes('\\react-dom\\') ||
              id.includes('/zustand/') ||
              id.includes('\\zustand\\')
            ) {
              return 'react';
            }
          }
          if (
            id.includes('packages/homepage-layout') ||
            id.includes('packages\\homepage-layout')
          ) {
            return 'schema';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    proxy: {
      '/admin': {
        target: 'http://localhost:4004',
        changeOrigin: true,
      },
      '/auth': {
        target: 'http://localhost:4004',
        changeOrigin: true,
      },
    },
  },
});
