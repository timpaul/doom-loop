import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  base: "/",
  server: {
    allowedHosts: ['doomloop.cc']
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.png', 'apple-touch-icon.png', 'silence.m4a'],
      workbox: {
        // Don't let the app's service worker hijack navigations to standalone test pages.
        navigateFallbackDenylist: [/^\/bgtest/],
      },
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
