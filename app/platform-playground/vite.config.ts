import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/platform-playground-ui/',
  plugins: [react()],
  css: {
    postcss: {
      plugins: [],
    },
  },
  worker: {
    format: 'es',
  },
  build: {
    outDir: 'dist',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (
              id.includes('@ui5/webcomponents') &&
              !id.includes('/generated/assets/') &&
              !id.includes('\\generated\\assets\\')
            ) {
              return 'ui5';
            }
            if (id.includes('@codemirror') || id.includes('/codemirror/')) {
              return 'codemirror';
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
});
