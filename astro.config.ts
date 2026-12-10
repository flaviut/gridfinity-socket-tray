import svelte from '@astrojs/svelte'
import { defineConfig } from 'astro/config'
import { prebuild } from './prebuild.ts'

export default defineConfig({
  integrations: [svelte()],
  build: { format: 'file', assetsPrefix: '.' },
  vite: {
    plugins: [prebuild()],
    build: { target: 'es2026', cssTarget: 'esnext' },
    // HTML links are page-relative; assets inside bundles are bundle-relative.
    experimental: { renderBuiltUrl: () => ({ relative: true }) },
    worker: { format: 'es' },
  },
})
