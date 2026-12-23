import { defineConfig } from 'vite'

export default defineConfig({
  // Relative addresses, so the demo also works from a subfolder
  base: './',
  worker: { format: 'es' },
  // These packages are loaded by address, not bundled
  optimizeDeps: { exclude: ['@ffmpeg/core', 'wawoff2'] },
})
