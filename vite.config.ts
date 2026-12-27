import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'app',
  // Relative paths: the build works from any folder of any static host.
  base: './',
  plugins: [react()],
  define: { global: 'globalThis' },
  build: { outDir: '../dist', emptyOutDir: true },
})
