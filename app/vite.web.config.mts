import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { fonts } from './fonts.mts'
import { i18n } from './i18n/plugin.mts'
import { mediaTokenFor } from './src/main/util/mediaToken'

const PORT = 5174

/** Starts a core with sample data next to Vite and returns how to reach it. */
async function demoCore(): Promise<string> {
  const exe = process.platform === 'win32' ? 'atriumd.exe' : 'atriumd'
  const binary = process.env.ATRIUM_CORE ?? resolve(__dirname, '../core/bin', exe)
  const args = ['--demo', '--with-parent', '--allow-origin', `http://localhost:${PORT}`]
  const child = spawn(binary, args, { stdio: ['pipe', 'pipe', 'inherit'] })
  for await (const line of createInterface({ input: child.stdout })) {
    const { port, token, version } = JSON.parse(line) as Record<string, string>
    return JSON.stringify({
      baseUrl: `http://127.0.0.1:${port}`,
      token,
      mediaToken: mediaTokenFor(token ?? ''),
      version,
    })
  }
  throw new Error('The demo core did not start. Build it first, see CONTRIBUTING.md.')
}

// Plain Vite on the renderer: the UI in a browser tab, with a demo core behind it.
export default defineConfig(async ({ command }) => ({
  root: resolve(__dirname, 'src/renderer'),
  plugins: [i18n(), fonts(), react()],
  define:
    command === 'serve'
      ? { 'import.meta.env.VITE_ATRIUM_CORE': JSON.stringify(await demoCore()) }
      : {},
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@': resolve(__dirname, 'src/renderer/src'),
    },
  },
  server: { port: PORT, strictPort: true },
}))
