import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

/** Which source this build is made from, so two builds with the same version number can be told apart. */
function buildId(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}

export default defineConfig({
  main: {
    define: { __BUILD_ID__: JSON.stringify(buildId()) },
    // Bundle the Anthropic SDK (the API-key check) into the main process, so the installer
    // never depends on node_modules being copied.
    build: { externalizeDeps: { exclude: ['@anthropic-ai/sdk'] } }
  },
  preload: {
    // A sandboxed preload cannot load other files: bundle everything into one.
    build: { externalizeDeps: false, isolatedEntries: true }
  },
  renderer: {
    plugins: [react()],
    resolve: {
      alias: { '@design': resolve(__dirname, 'design') }
    },
    build: {
      // Never inline files as data: URIs; the content security policy allows only 'self'.
      assetsInlineLimit: 0
    }
  }
})
