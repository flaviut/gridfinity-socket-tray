import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig, type Plugin } from 'vite'
import { prebuild } from './prebuild.ts'

function sharedSite(): Plugin {
  return {
    name: 'shared-site',
    apply: 'build',
    transformIndexHtml() {
      const origin = process.env.VITE_SHARED_SITE_ORIGIN
      if (!origin) return

      const home = new URL('/', origin)
      const shared = new URL('shared/', home)
      return [
        { tag: 'link', attrs: { rel: 'stylesheet', href: new URL('theme.css', shared).href }, injectTo: 'head-prepend' },
        { tag: 'script', attrs: { src: new URL('analytics.js', shared).href, defer: true }, injectTo: 'head' },
        {
          tag: 'nav',
          attrs: { class: 'site-home' },
          children: [{ tag: 'a', attrs: { href: home.href }, children: home.hostname }],
          injectTo: 'body-prepend',
        },
      ]
    },
  }
}

export default defineConfig({
  plugins: [svelte(), sharedSite(), prebuild()],
  base: './',
  input: ['index.html', 'submit-preset.html'],
  build: { target: 'es2026', cssTarget: 'esnext' },
  worker: { format: 'es' },
})
