import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { defineConfig, type Plugin } from 'vite'

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8')) as {
  version: string
}

/**
 * The 3D scene is a lazy chunk (so the UI shell can paint first), but it is needed on every
 * visit. A modulepreload link lets the browser fetch it in parallel with the entry chunk
 * instead of discovering it only after the entry has run.
 */
function preloadSceneChunk(): Plugin {
  // Resolved `base` (e.g. '/autonomous-robot-lab/' for a GitHub Pages project site).
  let base = '/'
  return {
    name: 'robot-lab:preload-scene-chunk',
    apply: 'build',
    configResolved(config) {
      base = config.base
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        const chunk = Object.values(ctx.bundle ?? {}).find(
          (item) => item.type === 'chunk' && item.name === 'SimulationScene',
        )
        if (!chunk) return []
        return [
          { tag: 'link', attrs: { rel: 'modulepreload', crossorigin: '', href: `${base}${chunk.fileName}` }, injectTo: 'head' },
        ]
      },
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), preloadSceneChunk()],
  define: {
    // Recorded in exported datasets so data can be traced to the app version that produced it.
    __APP_VERSION__: JSON.stringify(version),
  },
})
