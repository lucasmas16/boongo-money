'use strict'

const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const packageJson = require('../package.json')

const platform = process.argv[2]
const extensions = platform === 'win'
  ? new Set(['.exe'])
  : platform === 'mac'
    ? new Set(['.dmg', '.zip'])
    : null

if (!extensions) throw new Error('Informe a plataforma do checksum: win ou mac.')

const releaseDir = path.resolve(__dirname, '..', 'release')
const artifactPrefix = `BoongoMoney-${packageJson.version}-`
const artifacts = fs.readdirSync(releaseDir, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.startsWith(artifactPrefix) && extensions.has(path.extname(entry.name)))
  .map((entry) => entry.name)
  .sort((a, b) => a.localeCompare(b))

if (artifacts.length === 0) {
  throw new Error(`Nenhum artefato ${platform} da versão ${packageJson.version} foi encontrado.`)
}

const lines = artifacts.map((name) => {
  const bytes = fs.readFileSync(path.join(releaseDir, name))
  return `${createHash('sha256').update(bytes).digest('hex')}  ${name}`
})
const outputName = `SHA256SUMS-${packageJson.version}-${platform}.txt`
fs.writeFileSync(path.join(releaseDir, outputName), `${lines.join('\n')}\n`, 'utf8')
console.log(`checksums: release/${outputName}`)
