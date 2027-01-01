// Monta build/icon.ico (multi-resolucao, payloads PNG) e build/icon.png (256)
// a partir do JSON salvo pelo preview_eval (base64 PNG por tamanho).
const fs = require('fs')
const path = require('path')

const SRC = process.argv[2]
if (!SRC) { console.error('uso: node mkico.cjs <arquivo-resultado>'); process.exit(1) }

let raw = fs.readFileSync(SRC, 'utf8')
let obj
try {
  obj = JSON.parse(raw)
} catch {
  const a = raw.indexOf('{'); const b = raw.lastIndexOf('}')
  obj = JSON.parse(raw.slice(a, b + 1))
}
if (!obj.ok) { console.error('eval falhou:', obj.err); process.exit(1) }

const data = obj.data
const sizes = [16, 24, 32, 48, 64, 128, 256]
const pngs = sizes.map((s) => ({ size: s, buf: Buffer.from(data[String(s)], 'base64') }))

// salva o PNG 256 separado (para electron-builder, se preciso)
fs.writeFileSync(path.join(__dirname, 'icon.png'), pngs.find((p) => p.size === 256).buf)

// === monta o .ico ===
const count = pngs.length
const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0) // reserved
header.writeUInt16LE(1, 2) // type = icon
header.writeUInt16LE(count, 4)

const entries = Buffer.alloc(16 * count)
let offset = 6 + 16 * count
const dirOffsets = []
for (let i = 0; i < count; i++) {
  const { size, buf } = pngs[i]
  const e = i * 16
  entries.writeUInt8(size >= 256 ? 0 : size, e + 0) // width (0 = 256)
  entries.writeUInt8(size >= 256 ? 0 : size, e + 1) // height
  entries.writeUInt8(0, e + 2) // color count
  entries.writeUInt8(0, e + 3) // reserved
  entries.writeUInt16LE(1, e + 4) // planes
  entries.writeUInt16LE(32, e + 6) // bit count
  entries.writeUInt32LE(buf.length, e + 8) // bytes in resource
  entries.writeUInt32LE(offset, e + 12) // image offset
  dirOffsets.push(offset)
  offset += buf.length
}

const ico = Buffer.concat([header, entries, ...pngs.map((p) => p.buf)])
fs.writeFileSync(path.join(__dirname, 'icon.ico'), ico)

console.log('icon.ico:', ico.length, 'bytes,', count, 'imagens', sizes.join('/'))
console.log('icon.png:', pngs.find((p) => p.size === 256).buf.length, 'bytes (256x256)')
console.log('tamanhos PNG:', pngs.map((p) => `${p.size}:${p.buf.length}`).join('  '))
