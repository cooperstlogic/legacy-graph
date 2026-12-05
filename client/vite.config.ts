import path from "path"
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { TanStackRouterVite } from '@tanstack/router-plugin/vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    TanStackRouterVite(),
    tailwindcss(),
    react()
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  define: {
    __VERSION__: JSON.stringify('0.16.34'),
  },
  build: {
    // Not the default "assets": the backend serves the family's data assets at
    // /assets/, and serves this build from the same origin when self-hosted.
    assetsDir: 'static',
  },
  server: {
    proxy: {
      '/api': {
        target: `http://localhost:${process.env.API_PORT ?? 3000}`,
        changeOrigin: true
      },
      '/assets/': {
        target: `http://localhost:${process.env.API_PORT ?? 3000}`,
        changeOrigin: true
      }
    }
  }
})
