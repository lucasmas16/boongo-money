// Synthetic fixtures only. Run with Node 24: node tools/test-mercadopago.mjs
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const result = await build({
  entryPoints: [fileURLToPath(new URL('../src/lib/statements/parsers.ts', import.meta.url))],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
})
const { parseStatement } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)

for (const heading of ['Movimentações na fatura', 'Detalhes de consumo']) {
  const pages = [
    ['Mercado Pago', 'Vencimento: 20/10/2099', 'Total R$ 125,50'],
    [heading, 'Cartão Visa [************1234]', 'Data Movimentações Valor em R$',
      '12/09 LOJA EXEMPLO Parcela 2 de 27 R$ 100,00',
      '20/09 MERCADO EXEMPLO R$ 25,50', 'Total R$ 125,50'],
    [heading, 'Cartão Visa [************5678]',
      '21/09 Pagamento da fatura - R$ 80,00'],
  ]
  const st = parseStatement({ kind: 'pdf', fileName: 'synthetic.pdf', pages, fullText: pages.flat().join('\n') })
  assert.equal(st.transactions.length, 3, heading)
  assert.equal(st.mesRef, '2099-10')
  assert.equal(st.totalFatura, 12550)
  assert.deepEqual(st.transactions[0], {
    data: '2099-09-12', descricao: 'LOJA EXEMPLO', valor: 10000,
    parcelaNum: 2, parcelaTotal: 27, tipo: 'compra', cartaoFinal: '1234',
  })
  assert.equal(st.transactions[1].parcelaNum, null)
  assert.equal(st.transactions[2].tipo, 'pagamento')
  assert.equal(st.transactions[2].valor, -8000)
  assert.equal(st.transactions[2].cartaoFinal, '5678')
  assert.equal(st.transactions.filter(t => t.tipo !== 'pagamento').reduce((sum, t) => sum + t.valor, 0), st.totalFatura)
}
console.log('Mercado Pago: layouts antigo e novo, parcelas, cartões e pagamentos OK.')
