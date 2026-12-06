import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    // React and Supabase change rarely; keeping them in their own files lets
    // returning phones reuse them from cache after each site update.
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          if (/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom|@remix-run)\//.test(id)) return 'react'
          if (/node_modules\/(@supabase|iceberg-js|tslib)\//.test(id)) return 'supabase'
          return undefined
        },
      },
    },
  },
  // Keep component and function names through minification. Without this the
  // error screen can only report mangled identifiers like "Qe ‹ zt", which is
  // no more useful than reporting nothing -- and the screen tells people the
  // message points straight at the cause. Costs a little bundle size and buys
  // a crash report that names the screen.
  esbuild: { keepNames: true },
})
