import {defineConfig} from 'vite'
import react from '@vitejs/plugin-react'

// Asset CSP is injected by Tauri; policy lives in src-tauri/tauri.conf.json.
export default defineConfig({
  root: 'src/renderer',
  clearScreen: false,
  plugins: [react()],
  server: {host: '127.0.0.1', port: 1420, strictPort: true},
  build: {outDir: '../../out/tauri', emptyOutDir: true, target: 'es2022'},
})
