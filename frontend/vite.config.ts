import { fileURLToPath, URL } from 'node:url'

import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueDevTools from 'vite-plugin-vue-devtools'

// Vitest loads this config with command 'serve' but never binds a port or
// proxies, so it must not require the gitignored .env to be present.
const underTest = Boolean(process.env.VITEST)

export default defineConfig(({ mode, command }) => {
  // '' reads unprefixed vars too, which stay server-side unlike VITE_* ones.
  const env = loadEnv(mode, process.cwd(), '')
  const serving = command === 'serve' && !underTest

  if (!underTest) {
    // VITE_API_BASE_URL is inlined into the bundle, so `build` needs it too or
    // it ships as the string "undefined".
    const required = ['VITE_API_BASE_URL']
    if (serving) required.push('DEV_SERVER_PORT', 'API_PROXY_PATH', 'API_PROXY_TARGET')

    const missing = required.filter((key) => !env[key])
    if (missing.length > 0) {
      throw new Error(`Missing env vars: ${missing.join(', ')}. Copy .env.example to .env.`)
    }
  }

  const port = Number(env.DEV_SERVER_PORT)
  if (serving && !Number.isInteger(port)) {
    throw new Error(`DEV_SERVER_PORT must be an integer, got '${env.DEV_SERVER_PORT}'.`)
  }

  return {
    plugins: [vue(), vueDevTools()],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    ...(serving
      ? {
          server: {
            port,
            strictPort: true,
            proxy: {
              [env.API_PROXY_PATH]: { target: env.API_PROXY_TARGET, changeOrigin: true },
            },
          },
        }
      : {}),
  }
})
