import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  base: '/ontology-ui/',
  plugins: [react()],
  resolve: {
    dedupe: ['n3'],
    alias: {
      '@tutorials/ontology': fileURLToPath(new URL('../../packages/ontology', import.meta.url)),
      // Force packages/ontology/*.js and app/ontology-studio/src/* onto the exact
      // same single n3 copy so the rdf chunk never bundles two copies of n3.
      n3: fileURLToPath(new URL('./node_modules/n3', import.meta.url)),
    },
  },
  worker: {
    format: 'es',
  },
  build: {
    outDir: 'dist',
    // Keep font files (e.g. Monaco codicon.ttf) as separate static assets
    // rather than data: URIs so AppRouter's CSP (`font-src 'self'`) allows them.
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('monaco-editor')) return 'monaco';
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
            if (id.includes('/n3/') || id.includes('\\n3\\')) return 'rdf';
            if (
              id.includes('@xyflow/') ||
              id.includes('@xyflow\\') ||
              id.includes('/d3-force/') ||
              id.includes('\\d3-force\\') ||
              id.includes('/d3-quadtree/') ||
              id.includes('\\d3-quadtree\\') ||
              id.includes('/d3-dispatch/') ||
              id.includes('\\d3-dispatch\\') ||
              id.includes('/d3-timer/') ||
              id.includes('\\d3-timer\\') ||
              id.includes('/html-to-image/') ||
              id.includes('\\html-to-image\\')
            ) {
              return 'canvas';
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
          if (id.includes('packages/ontology') || id.includes('packages\\ontology')) {
            return 'rdf';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    proxy: {
      '/graph': {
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
