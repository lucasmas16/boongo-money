import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  define: { 'import.meta.env.VITE_APP_VERSION': JSON.stringify('referencia') },
  build: { outDir: '../test-output/referencia', emptyOutDir: true },
})
