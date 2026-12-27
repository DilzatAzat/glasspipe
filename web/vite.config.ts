import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

declare const process: { env: { PORT?: string } }
const target = `http://127.0.0.1:${process.env.PORT || 3100}`
const http = { target, changeOrigin: true }

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/api': { ...http },
      '/health': { ...http },
      '/mcp': { ...http },
      '/ws': { ...http, ws: true },
    },
  },
})
