/**
 * Gera as PNGs-fonte (1024px) para o @capacitor/assets a partir do mascote Conde Boongo:
 *  - icon-only.png        : ícone completo (fundo escuro + mascote)
 *  - icon-background.png  : fundo (gradiente) do ícone adaptativo
 *  - icon-foreground.png  : mascote centralizado/transparente (zona segura do adaptativo)
 * Uso: node build/gen-android-icons.cjs
 */
const fs = require('fs')
const path = require('path')
const sharp = require('sharp')

const defs = `
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#241f33"/>
      <stop offset="1" stop-color="#0f0d17"/>
    </linearGradient>
  </defs>`

const bg = `
  <rect x="0" y="0" width="256" height="256" rx="56" fill="url(#bg)"/>
  <rect x="3" y="3" width="250" height="250" rx="53" fill="none" stroke="#f4c430" stroke-width="2" opacity="0.30"/>`

const mascot = `
  <g transform="translate(7,14) scale(1.21)">
    <path d="M44 200 C44 150 70 132 100 132 C130 132 156 150 156 200 Z" fill="#16121d"/>
    <path d="M70 138 C58 150 52 168 52 200 L70 200 C70 175 74 152 84 140 Z" fill="#2a1f3a"/>
    <path d="M130 138 C142 150 148 168 148 200 L130 200 C130 175 126 152 116 140 Z" fill="#2a1f3a"/>
    <path d="M74 132 L70 104 L92 128 Z" fill="#3a2b52"/>
    <path d="M126 132 L130 104 L108 128 Z" fill="#3a2b52"/>
    <path d="M68 142 L100 158 L132 142 L138 200 L62 200 Z" fill="#23232e"/>
    <path d="M88 140 L100 158 L112 140 L112 200 L88 200 Z" fill="#eef0f6"/>
    <path d="M88 140 L100 158 L84 176 L80 146 Z" fill="#1a1a22"/>
    <path d="M112 140 L100 158 L116 176 L120 146 Z" fill="#1a1a22"/>
    <path d="M100 158 L94 168 L100 200 L106 168 Z" fill="#cb2a2a"/>
    <path d="M82 150 Q100 172 118 150" fill="none" stroke="#f4c430" stroke-width="4" stroke-linecap="round"/>
    <path d="M82 150 Q100 172 118 150" fill="none" stroke="#ffe88a" stroke-width="1.5" stroke-linecap="round"/>
    <circle cx="100" cy="176" r="9" fill="#f4c430" stroke="#b8860b" stroke-width="1.5"/>
    <text x="100" y="181" text-anchor="middle" font-size="12" font-weight="bold" fill="#7a5c00" font-family="Arial, sans-serif">$</text>
    <rect x="90" y="118" width="20" height="20" rx="5" fill="#e7dcea"/>
    <path d="M68 86 C68 56 80 40 100 40 C120 40 132 56 132 86 C132 112 118 128 100 128 C82 128 68 112 68 86 Z" fill="#ece2ee"/>
    <path d="M68 84 L60 78 L70 92 Z" fill="#ece2ee"/>
    <path d="M132 84 L140 78 L130 92 Z" fill="#ece2ee"/>
    <path d="M66 84 C64 52 80 34 100 34 C120 34 136 52 134 84 C134 70 124 58 100 58 C76 58 66 70 66 84 Z" fill="#15141c"/>
    <path d="M92 56 L100 70 L108 56 C104 53 96 53 92 56 Z" fill="#15141c"/>
    <rect x="72" y="82" width="24" height="15" rx="4" fill="#0a0a0e"/>
    <rect x="104" y="82" width="24" height="15" rx="4" fill="#0a0a0e"/>
    <rect x="96" y="87" width="8" height="3" fill="#0a0a0e"/>
    <path d="M75 85 l7 0" stroke="#5b6b8c" stroke-width="2" stroke-linecap="round" opacity="0.8"/>
    <path d="M107 85 l7 0" stroke="#5b6b8c" stroke-width="2" stroke-linecap="round" opacity="0.8"/>
    <path d="M86 108 Q100 118 114 108" fill="none" stroke="#7a2230" stroke-width="2.5" stroke-linecap="round"/>
    <path d="M91 110 L88 120 L94 111 Z" fill="#ffffff"/>
    <path d="M109 110 L112 120 L106 111 Z" fill="#ffffff"/>
  </g>`

const wrap = (inner) =>
  `<svg width="1024" height="1024" viewBox="0 0 256 256" xmlns="http://www.w3.org/2000/svg">${inner}</svg>`

// foreground: mascote centralizado (centro do bbox ~128,155) e reduzido p/ a zona segura
const foreground = wrap(`<g transform="translate(128 128) scale(0.62) translate(-128 -155)">${mascot}</g>`)
const iconOnly = wrap(defs + bg + mascot)
const background = wrap(defs + bg)

const outDir = path.join(__dirname, '..', 'assets')
fs.mkdirSync(outDir, { recursive: true })

async function render(name, svg) {
  const file = path.join(outDir, name)
  await sharp(Buffer.from(svg)).png().toFile(file)
  console.log('ok', name)
}

;(async () => {
  await render('icon-only.png', iconOnly)
  await render('icon-background.png', background)
  await render('icon-foreground.png', foreground)
})()
