import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  build: { target: 'es2026', cssTarget: 'esnext' },
  worker: { format: 'es' },
})
