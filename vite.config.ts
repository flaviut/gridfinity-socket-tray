import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig, type Plugin } from 'vite'

function sharedSite(): Plugin {
  return {
    name: 'shared-site',
    apply: 'build',
    transformIndexHtml() {
      const origin = process.env.VITE_SHARED_SITE_ORIGIN
      if (!origin) return

      const shared = new URL('/shared/', origin)
      return [
        { tag: 'link', attrs: { rel: 'stylesheet', href: new URL('theme.css', shared).href }, injectTo: 'head-prepend' },
        { tag: 'script', attrs: { src: new URL('analytics.js', shared).href, defer: true }, injectTo: 'head' },
      ]
    },
  }
}

export default defineConfig({
  plugins: [svelte(), sharedSite()],
  base: './',
  build: { target: 'es2026', cssTarget: 'esnext' },
  worker: { format: 'es' },
})
