import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

// NEURO-SPECTRA — Vite + Vue 3.5 (pure ES2024 JavaScript, 0.0% TypeScript)
export default defineConfig({
  plugins: [vue()],
  assetsInclude: ['**/*.glsl'],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    allowedHosts: true,
    hmr: { clientPort: 443 }
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    allowedHosts: true
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 1600
  }
})
