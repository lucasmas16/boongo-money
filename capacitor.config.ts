import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.boongo.money',
  appName: 'BoongoMoney',
  // app empacota o build estático do Vite (offline, local-first)
  webDir: 'dist',
}

export default config
