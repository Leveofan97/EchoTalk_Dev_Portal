import { fileURLToPath, URL } from 'node:url'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig(({ command, mode }) => {
  const tlsDir =
    process.env.ECHOTALK_DEV_TLS_DIR ||
    join(
      process.env.LOCALAPPDATA || '',
      'EchoTalk',
      'dev-tls',
    )

  const keyPath = join(tlsDir, 'localhost-key.pem')
  const certPath = join(tlsDir, 'localhost.pem')

  const useHttps =
    command === 'serve' && mode === 'devprod'

  if (
    useHttps &&
    (!existsSync(keyPath) || !existsSync(certPath))
  ) {
    throw new Error(
      `EchoTalk local TLS certificates not found: ${tlsDir}`,
    )
  }

  const https = useHttps
    ? {
      key: readFileSync(keyPath),
      cert: readFileSync(certPath),
    }
    : undefined

  return {
    plugins: [vue()],

    resolve: {
      alias: {
        '@': fileURLToPath(
          new URL('./src', import.meta.url),
        ),
      },
    },

    server: {
      host: '127.0.0.1',
      port: 3000,
      strictPort: true,
      https,
      open: useHttps
        ? 'https://localhost:3000/'
        : false,
    },
  }
})
