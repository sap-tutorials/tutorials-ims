import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/prompt-optimizer-ui/',
  plugins: [react()],
  build: {
    outDir: 'dist',
    // Keep font files as separate static assets rather than data: URIs so
    // AppRouter's CSP (`font-src 'self'`) allows them.
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        manualChunks(id) {
          if (id.includes('node_modules')) {
            // Pin @ui5/webcomponents-base and UI5 component code into a single `ui5`
            // chunk so Theme/Boot singletons are never duplicated, while letting UI5's
            // lazy i18n/CLDR/theme asset JSON chunks stay dynamically code-split.
            if (
              id.includes('@ui5/webcomponents') &&
              !id.includes('/generated/assets/') &&
              !id.includes('\\generated\\assets\\')
            ) {
              return 'ui5';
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
          return undefined;
        },
      },
    },
  },
  server: {
    proxy: {
      '/prompt-optimizer-api': {
        target: 'http://localhost:4004',
        changeOrigin: true,
      },
      '/auth': {
        target: 'http://localhost:4004',
        changeOrigin: true,
      },
      '/chat': {
        target: 'http://localhost:4004',
        changeOrigin: true,
      },
    },
  },
});
