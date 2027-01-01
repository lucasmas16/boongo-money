// Mede a abertura do cofre com o código do app atual, nas mesmas condições da tela em Dioxus.
import { futureCommitments } from '../../../src/data/analytics'
import { loadDatabase } from '../../../src/db/database'
import { openBgm } from '../../../src/lib/bgm'

Object.assign(window, {
  async abrirReferencia(url: string, password: string) {
    const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer())
    const inicio = performance.now()
    await loadDatabase((await openBgm(bytes, { password })).dbBytes)
    futureCommitments(12)
    return Math.round(performance.now() - inicio)
  },
})
