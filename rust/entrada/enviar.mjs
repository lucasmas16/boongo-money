#!/usr/bin/env node
// Põe um gasto ou um arquivo na caixa de entrada do BoongoMoney. É por aqui que a ponte do WhatsApp entrega.
// Só usa o que já vem no Node. O contrato está no LEIAME desta pasta (README.md).
import { createHash, webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const { subtle } = webcrypto
const CURVA = { name: 'ECDH', namedCurve: 'P-256' }
export const LIMITE = 25 * 1024 * 1024
export const FORMAS = ['credito', 'debito', 'pix', 'boleto', 'dinheiro']

/** Falha com um `codigo` fixo, para quem chama decidir o que responder. */
export class Falha extends Error {
  constructor(codigo, texto) {
    super(texto)
    this.codigo = codigo
  }
}

const sha256 = (x) => createHash('sha256').update(x).digest()

/** A mesma mensagem dá sempre o mesmo item: reenviar não repete o gasto. */
export const itemDaMensagem = (mensagem) => sha256(`boongomoney ${mensagem}`).toString('hex').slice(0, 32)

/** Fecha o conteúdo para a chave pública do cofre. Cada item usa uma chave descartável, então nem quem enviou abre depois. */
export async function fechar(publica, cofre, item, dados, arquivo = Buffer.alloc(0)) {
  const { publicKey, privateKey } = await subtle.generateKey(CURVA, false, ['deriveBits'])
  const descartavel = Buffer.from(await subtle.exportKey('raw', publicKey))
  const dela = await subtle.importKey('raw', publica, CURVA, false, [])
  const comum = await subtle.importKey('raw', await subtle.deriveBits({ name: 'ECDH', public: dela }, privateKey, 256), 'HKDF', false, ['deriveBits'])
  const salt = Buffer.concat([descartavel, publica])
  const segredo = Buffer.from(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: Buffer.from('boongomoney entrada 1') }, comum, 352))
  const chave = await subtle.importKey('raw', segredo.subarray(0, 32), 'AES-GCM', false, ['encrypt'])
  const json = Buffer.from(JSON.stringify(dados)), tamanho = Buffer.alloc(4)
  tamanho.writeUInt32LE(json.length)
  const cifrado = await subtle.encrypt({ name: 'AES-GCM', iv: segredo.subarray(32), additionalData: Buffer.from(`BGE1 ${cofre} ${item}`) }, chave, Buffer.concat([tamanho, json, arquivo]))
  return Buffer.concat([Buffer.from('BGE1'), sha256(publica).subarray(0, 8), descartavel, Buffer.from(cifrado)])
}

const hoje = (d = new Date()) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-')

function conferir({ mensagem, gasto, arquivo }) {
  if (!mensagem) throw new Falha('invalido', 'Falta o identificador da mensagem.')
  if (!gasto === !arquivo) throw new Falha('invalido', 'Mande um gasto ou um arquivo.')
  if (gasto && !(Number.isInteger(gasto.valor) && gasto.valor > 0)) throw new Falha('invalido', 'O valor precisa ser um inteiro em centavos, maior que zero.')
  if (gasto?.forma && !FORMAS.includes(gasto.forma)) throw new Falha('invalido', `A forma precisa ser uma destas: ${FORMAS.join(', ')}.`)
  if (arquivo && !(arquivo.nome && arquivo.bytes?.length)) throw new Falha('invalido', 'O arquivo está vazio ou sem nome.')
  if (arquivo?.bytes.length > LIMITE) throw new Falha('grande', 'O arquivo tem mais de 25 MB.')
}

const pedirEm = (endereco) => async (metodo, caminho, body) => {
  try {
    return await fetch(new URL(`/api/cofres${caminho}`, endereco), { method: metodo, body, headers: { 'x-boongo': '1' }, redirect: 'manual', signal: AbortSignal.timeout(60_000) })
  } catch {
    throw new Falha('fora', 'O servidor do BoongoMoney não respondeu.')
  }
}

/** Os cofres que recebem agora, com a chave pública de cada um. Só consulta. */
export async function quemRecebe({ endereco = 'http://localhost:4180', cofre } = {}) {
  const pedir = pedirEm(endereco)
  let ids = [cofre]
  if (!cofre) {
    const r = await pedir('GET', '')
    if (!r.ok) throw new Falha('fora', `O servidor do BoongoMoney recusou o pedido (${r.status}).`)
    ids = (await r.json()).cofres.map((c) => c.id)
  }
  const cofres = await Promise.all(ids.map(async (id) => {
    const r = await pedir('GET', `/${id}/entrada`)
    const { chave } = r.ok ? await r.json() : {}
    return { id, publica: chave && Buffer.from(chave, 'base64') }
  }))
  return cofres.filter((c) => c.publica)
}

/**
 * Entrega um item. Devolve "novo" ou "repetido", quando esta mensagem já tinha chegado.
 * `cofre` só é preciso quando mais de um cofre do servidor recebe pelo WhatsApp.
 */
export async function enviar({ endereco = 'http://localhost:4180', cofre, mensagem, recebido = hoje(), texto, gasto, arquivo }) {
  conferir({ mensagem, gasto, arquivo })
  const item = itemDaMensagem(mensagem)
  // Na segunda vez, a chave do cofre pode ter acabado de mudar.
  for (let vez = 0; vez < 2; vez++) {
    const prontos = await quemRecebe({ endereco, cofre })
    if (!prontos.length) throw new Falha('desligado', 'Nenhum cofre recebe pelo WhatsApp. No app, abra Menu, WhatsApp, e toque em “Receber neste cofre”.')
    if (prontos.length > 1) throw new Falha('qual-cofre', 'Mais de um cofre recebe pelo WhatsApp. Diga qual.')
    const [{ id, publica }] = prontos
    const fechado = await fechar(publica, id, item, { v: 1, recebido, texto, gasto, arquivo: arquivo?.nome }, arquivo?.bytes)
    const r = await pedirEm(endereco)('PUT', `/${id}/entrada/${item}`, fechado)
    if (r.status === 201) return 'novo'
    if (r.status === 200) return 'repetido'
    if (r.status !== 409) throw new Falha('recusado', `O BoongoMoney recusou o item (${r.status}). ${(await r.text()).slice(0, 200)}`)
  }
  throw new Falha('recusado', 'A chave do cofre mudou durante o envio. Tente de novo.')
}

/** "1.234,56" ou "1234.56" em centavos. */
function centavos(t = '') {
  const [, inteiro, fracao = ''] = t.replace(/^R\$\s*/, '').match(/^(\d{1,3}(?:\.\d{3})+|\d+)(?:[,.](\d{1,2}))?$/) ?? []
  return inteiro ? Number(inteiro.replaceAll('.', '')) * 100 + Number(fracao.padEnd(2, '0')) : 0
}

// Para experimentar sem o WhatsApp: npm run novo:enviar -- "Mercado Exemplo" 159,90 credito 1234
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [primeiro, valor, forma = '', final] = process.argv.slice(2)
  const base = { endereco: process.env.BOONGO_ENDERECO, cofre: process.env.BOONGO_COFRE, mensagem: `teste ${webcrypto.randomUUID()}` }
  try {
    if (!primeiro) throw new Falha('invalido', 'Use: npm run novo:enviar -- "Onde foi" 159,90 credito 1234\n ou: npm run novo:enviar -- caminho/da/fatura.pdf')
    const como = valor === undefined
      ? await enviar({ ...base, arquivo: { nome: basename(primeiro), bytes: readFileSync(primeiro) } })
      : await enviar({ ...base, gasto: { onde: primeiro, valor: centavos(valor), forma, cartao_final: final } })
    console.log(como === 'novo' ? 'Entregue. No app, abra Menu, WhatsApp.' : 'Esta mensagem já tinha chegado.')
  } catch (e) {
    console.error(e.code === 'ENOENT' ? `Não achei o arquivo ${primeiro}.` : e.message)
    process.exitCode = 1
  }
}
