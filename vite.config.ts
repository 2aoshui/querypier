import { defineConfig } from 'vite'
export default defineConfig({
  base: './',
  build: {
    outDir: 'dist/ui',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/@xterm/')) return 'xterm'
          if (id.includes('/@codemirror/') || id.includes('/@lezer/')) return 'editor'
          if (id.includes('/sql-formatter/')) return 'format'
        },
      },
    },
  },
})
