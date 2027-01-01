import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({ plugins: [react()], build: { outDir: '../test-output/react', emptyOutDir: true } })
