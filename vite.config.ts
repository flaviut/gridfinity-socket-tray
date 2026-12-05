import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [svelte()],
  base: './',
  build: { target: 'es2026', cssTarget: 'esnext' },
  worker: { format: 'es' },
})
