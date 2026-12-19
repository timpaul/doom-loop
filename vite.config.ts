import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { readdirSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

const COMMUNITY_TIMESTAMPS_VIRTUAL_ID = 'virtual:community-timestamps'
const RESOLVED_COMMUNITY_TIMESTAMPS_ID = '\0' + COMMUNITY_TIMESTAMPS_VIRTUAL_ID

function getFileTimestampMs(absPath: string, relPath: string): number {
  try {
    // If the file is untracked or has uncommitted local edits, use its filesystem mtime
    const status = execFileSync('git', ['status', '--porcelain', '--', relPath], { encoding: 'utf8' }).trim()
    if (!status) {
      const gitTime = execFileSync('git', ['log', '-1', '--format=%at', '--', relPath], { encoding: 'utf8' }).trim()
      if (gitTime) {
        const seconds = Number(gitTime)
        if (Number.isFinite(seconds) && seconds > 0) {
          return seconds * 1000
        }
      }
    }
  } catch {
    // Fall back to filesystem mtime if git is unavailable
  }
  return statSync(absPath).mtimeMs
}

function communityTimestampsPlugin(): Plugin {
  const communityDir = resolve(__dirname, 'src/audio/community')
  return {
    name: 'community-timestamps',
    resolveId(id) {
      if (id === COMMUNITY_TIMESTAMPS_VIRTUAL_ID) {
        return RESOLVED_COMMUNITY_TIMESTAMPS_ID
      }
    },
    load(id) {
      if (id !== RESOLVED_COMMUNITY_TIMESTAMPS_ID) return
      const timestamps: Record<string, number> = {}
      try {
        for (const file of readdirSync(communityDir)) {
          if (!file.endsWith('.json')) continue
          const absPath = resolve(communityDir, file)
          const relPath = `src/audio/community/${file}`
          timestamps[file] = getFileTimestampMs(absPath, relPath)
        }
      } catch {
        // Ignore if directory does not exist
      }
      return `export default ${JSON.stringify(timestamps)};`
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  base: "/",
  server: {
    allowedHosts: ['doomloop.cc']
  },
  plugins: [
    communityTimestampsPlugin(),
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.png', 'apple-touch-icon.png', 'silence.m4a'],
      manifest: {
        name: 'Doom Loop',
        short_name: 'Doom Loop',
        description: 'A music tool optimised for generative drone and ambient.',
        theme_color: '#121212',
        background_color: '#121212',
        display: 'standalone',
        icons: [
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png'
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png'
          }
        ]
      }
    })
  ],
})
