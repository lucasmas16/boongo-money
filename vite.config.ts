import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { readFileSync } from 'node:fs'

const packageJson = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(packageJson.version)) {
  throw new Error('package.json contém uma versão semântica inválida.')
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // A UI, os cabeçalhos BGM e os metadados Electron usam a mesma fonte de versão.
  define: { 'import.meta.env.VITE_APP_VERSION': JSON.stringify(packageJson.version) },
  // sqlite-wasm não pode ser pré-empacotado pelo otimizador do Vite (carrega .wasm próprio)
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
})
