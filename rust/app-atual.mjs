// Usa o código do app atual (sem navegador) para criar cofres inventados e conferir os que o app novo grava.
//   node rust/app-atual.mjs gerar <cofre.bgm> <esperado.json>
//   node rust/app-atual.mjs conferir <cofre.bgm> <esperado.json>
//   node rust/app-atual.mjs referencia rust/cofre/tests/referencia.json   (o que o app atual grava em cada lançamento; cria também o -fechamento.json, o -patrimonio.json e o -importacao.json)
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import * as XLSX from 'xlsx'
import { DOCUMENTOS, PLANILHAS } from './documentos.mjs'

const [acao, arquivo, json] = process.argv.slice(2)
// Lançamentos inventados, repetidos em cofre/tests/lancamentos.rs a partir do arquivo de referência.
const ROTEIRO = [
  { estabelecimento: 'Mercado Exemplo', valorParcela: 18_740, primeiraFatura: '2027-01', dataCompra: '2026-12-20', categoria: 'Mercado' },
  { estabelecimento: 'Notebook Fictício', valorParcela: 41_990, primeiraFatura: '2026-11', parcelas: { inicio: 1, total: 3 }, descricao: 'trabalho' },
  { estabelecimento: 'Geladeira Modelo', valorParcela: 32_900, primeiraFatura: '2026-12', parcelas: { inicio: 4, total: 6 } },
  { estabelecimento: 'Streaming Fictício', valorParcela: 3_990, primeiraFatura: '2026-12', recorrente: true },
  { aprende: ['Streaming Fictício', 'Assinaturas'] },
  { estabelecimento: 'STREAMING FICTICIO BR', valorParcela: 5_000, primeiraFatura: '2027-02' },
  { estabelecimento: 'Super Ficticio 24h', valorParcela: 700, primeiraFatura: '2027-02' },
  { exclui: ['Notebook Fictício', '2026-12'] },
]
// O mesmo para o Fechamento, em cofre/tests/fechamento.rs. Os meses são vistos depois de cada passo.
const ROTEIRO_FECHAMENTO = [
  { conta: { descricao: 'Aluguel Exemplo', valorPrevisto: 165_000, diaVencimento: 31, valorVariavel: false, mesInicio: '2026-11', mesFim: null } },
  { conta: { descricao: 'Luz Fictícia', valorPrevisto: 20_000, diaVencimento: 15, valorVariavel: true, mesInicio: '2026-12', mesFim: null } },
  { conta: { descricao: 'Curso Inventado', valorPrevisto: 39_000, diaVencimento: null, valorVariavel: false, mesInicio: '2026-12', mesFim: '2027-02' } },
  { avulsa: ['2026-12', 'Taxa Modelo', 5_500, '2026-12-18'] },
  { receita: { descricao: 'Salário Fictício', valorPrevisto: 620_000, mesRef: '2026-11', recorrente: true, valorVariavel: false } },
  { receita: { descricao: 'Aula Exemplo', valorPrevisto: 80_000, mesRef: '2026-12', recorrente: true, valorVariavel: true, mesFim: '2027-03' } },
  { receita: { descricao: 'Venda Inventada', valorPrevisto: 30_000, mesRef: '2027-01', recorrente: false, valorVariavel: false } },
  { confirmaConta: ['Luz Fictícia', '2026-12', 23_410] },
  { pagaConta: ['Luz Fictícia', '2026-12', true] },
  { pagaConta: ['Aluguel Exemplo', '2026-12', true] },
  { pagaConta: ['Aluguel Exemplo', '2026-12', false] },
  { recebe: ['Aula Exemplo', '2026-12', 76_000] },
  { pagaFatura: ['2027-01'] },
  { encerraConta: ['Luz Fictícia', '2026-12'] },
  { encerraConta: ['Aluguel Exemplo', '2027-01'] },
  { encerraReceita: ['Aula Exemplo', '2027-02'] },
  { encerraReceita: ['Salário Fictício', '2026-12'] },
]
const MESES_FECHAMENTO = ['2026-11', '2026-12', '2027-01', '2027-02', '2027-03']
if (acao === 'referencia') {
  // Data fixa, para o resultado não depender do dia em que se roda.
  const Data = Date
  const hoje = new Data(2026, 11, 20, 12).getTime()
  globalThis.Date = class extends Data { constructor(...a) { a.length ? super(...a) : super(hoje) } static now() { return hoje } }
}
globalThis.window ??= globalThis
const cacheDir = mkdtempSync(join(tmpdir(), 'cofre-'))
const servidor = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)), cacheDir, logLevel: 'error', appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true },
})
const mod = (p) => servidor.ssrLoadModule(p)
let codigo = 0
try {
  const [db, bgm, repos, analises, meses, cripto, frases] = await Promise.all(
    ['/src/db/database.ts', '/src/lib/bgm.ts', '/src/data/repos.ts', '/src/data/analytics.ts', '/src/lib/months.ts', '/src/lib/crypto.ts', '/src/lib/recovery.ts'].map(mod))
  const retrato = () => ({
    schema: db.schemaVersion(),
    tabelas: db.tableCounts(),
    guardado: { contas: analises.netWorth().contas, investimentos: analises.netWorth().investimentos, metas: repos.listGoals().map((g) => [g.descricao, g.valorAlvo, g.dataAlvo, g.status, g.valorAlcancado]) },
    importado: {
      arquivos: db.exec('SELECT file_hash FROM import_batches ORDER BY 1').map((l) => l[0]),
      janeiro: [...repos.cardTotalsByMonth('2027-01').values()].reduce((a, b) => a + b, 0),
      movimentos: db.exec('SELECT COUNT(*) FROM account_transactions')[0][0],
    },
    meses: Array.from({ length: 12 }, (_, i) => analises.monthCommitment(meses.addMonths(meses.currentMonth(), i))),
  })
  if (acao === 'gerar') {
    await db.createDatabase()
    repos.ensureDefaultCategories()
    const m = (n) => meses.addMonths(meses.currentMonth(), n)
    const cartao = (nome, diaFechamento, diaVencimento) => repos.saveCard({ nome, emissor: null, bandeira: null, final: null, limiteTotal: 800_000, limiteDisponivel: null, diaVencimento, melhorDiaCompra: null, diaFechamento })
    const azul = cartao('Cartão Azul', 25, 5), verde = cartao('Cartão Verde', 3, 10)
    const compra = (cardId, estabelecimento, valorParcela, inicio, total, recorrente = false) => repos.addPurchase({ cardId, estabelecimento, descricao: null, dataCompra: null, valorParcela, primeiraFatura: m(0), parcelas: total ? { inicio, total } : null, recorrente })
    compra(azul, 'Mercado Exemplo', 68_740); compra(azul, 'Notebook Fictício', 41_990, 4, 12); compra(verde, 'Geladeira Modelo', 32_900, 1, 10)
    compra(verde, 'Viagem Inventada', 57_500, 2, 6); compra(azul, 'Streaming Fictício', 3_990, 0, 0, true)
    const fixa = (descricao, valorPrevisto, mesFim = null) => repos.saveProvisioned({ descricao, accountId: null, valorPrevisto, diaVencimento: 10, recorrencia: 'mensal', valorVariavel: false, mesInicio: m(0), mesFim })
    fixa('Aluguel Exemplo', 165_000); fixa('Internet Exemplo', 11_990); fixa('Curso Inventado', 39_000, m(5))
    repos.saveIncome({ descricao: 'Salário Fictício', valorPrevisto: 620_000, mesRef: m(0), recorrente: true })
    repos.ensureMonthInstances(m(0))
    const banco = repos.saveAccount({ banco: 'Banco Exemplo', apelido: 'Principal', saldo: 842_000, limiteChequeEspecial: null })
    const extrato = [['05', 'SALARIO FICTICIO', 620_000, 0], ['06', 'PIX MERCADO EXEMPLO', -18_740, 0], ['07', 'TARIFA PACOTE INVENTADO', -2_990, 1]]
    for (const [i, [dia, descricao, valor, suspeito]] of extrato.entries()) db.exec("INSERT INTO account_transactions (id, account_id, mes_ref, data, descricao, valor, dedup_key, suspeito, created_at) VALUES (?,?,?,?,?,?,?,?,'')", [randomUUID(), banco, m(0), `${m(0)}-${dia}`, descricao, valor, String(i), suspeito])
    const tesouro = repos.saveInvestment({ instituicao: 'Tesouro Inventado', tipo: 'renda_fixa', indexador: 'IPCA', valorAportado: 1_000_000, valorAtual: 1_084_000, dataAporte: null, dataPrevistaResgate: null, observacao: 'anotação inventada' })
    repos.linkGoalInvestment(repos.saveGoal({ descricao: 'Viagem Exemplo', valorAlvo: 900_000, dataAlvo: `${m(8)}-28` }), tesouro, 60)
    // Volume parecido com alguns anos de uso, em meses passados.
    for (let i = 1; i <= 3000; i++) repos.addPurchase({ cardId: i % 2 ? azul : verde, estabelecimento: `Loja Inventada ${i % 180}`, descricao: null, dataCompra: null, valorParcela: 1_000 + (i * 37) % 24_000, primeiraFatura: m(-1 - (i % 36)), parcelas: null, recorrente: false })
    // Sorteadas a cada geração; ficam só em esperado.json, fora do Git.
    const chave = cripto.randomBytes(32), senha = randomUUID(), frase = frases.generatePhrase()
    const { bytes } = await bgm.sealBgm(chave, await bgm.createKeyEnvelopes(chave, senha, frase), db.exportDatabase(), { schemaVersion: db.schemaVersion(), profileName: 'Cofre de teste', deviceId: 'teste', backupSeq: 1, parentHash: null })
    writeFileSync(arquivo, bytes)
    writeFileSync(json, JSON.stringify({ senha, frase, ...retrato() }, null, 1))
    console.log(`Cofre inventado: ${(bytes.length / 1024).toFixed(0)} KB`)
  } else if (acao === 'conferir') {
    const e = JSON.parse(readFileSync(json, 'utf8'))
    for (const segredo of [{ password: e.senha }, { phrase: e.frase }]) {
      const r = await bgm.openBgm(new Uint8Array(readFileSync(arquivo)), segredo)
      await db.loadDatabase(r.dbBytes)
      // Só compara o que o JSON traz; sem nada, basta abrir e passar na integridade.
      const agora = retrato()
      const diferentes = Object.keys(agora).filter((k) => e[k] !== undefined && JSON.stringify(e[k]) !== JSON.stringify(agora[k]))
      console.log(JSON.stringify({ abriuCom: Object.keys(segredo)[0], nome: r.header.profile_name, seq: r.header.backup_seq, anterior: !!r.header.parent_hash, integridade: 'ok', igualAoEsperado: !diferentes.length }))
      if (e.meses) {
        // Abrir os meses no app atual cria as contas e receitas que faltam; nada que foi tirado pode voltar.
        for (const { mes } of e.meses) { repos.ensureMonthInstances(mes); repos.ensureMonthIncomes(mes) }
        if (JSON.stringify(retrato().meses) !== JSON.stringify(e.meses)) { codigo = 1; console.error('os meses mudaram ao abrir o Fechamento', JSON.stringify(retrato().meses)) }
      }
      for (const k of diferentes) { codigo = 1; console.error(k, JSON.stringify(agora[k]).slice(0, 900), '\n', JSON.stringify(e[k]).slice(0, 900)) }
    }
  } else if (acao === 'referencia') {
    await db.createDatabase()
    repos.ensureDefaultCategories()
    const cardId = repos.saveCard({ nome: 'Cartão Azul', emissor: 'outro', bandeira: null, final: null, limiteTotal: null, limiteDisponivel: null, diaVencimento: 5, melhorDiaCompra: null, diaFechamento: 25 })
    const categoria = (nome) => repos.listCategories().find((c) => c.nome === nome)?.id ?? null
    // Sem ids: cada grupo vira a ordem em que apareceu.
    const linhas = () => {
      const grupos = []
      return db.exec(`SELECT e.estabelecimento, e.descricao, e.data_compra, e.invoice_mes, e.valor_parcela, e.parcela_num, e.parcela_total, e.valor_total_compra,
        e.grupo_parcelamento_id, e.recorrente, e.origem, e.status_conciliacao, c.nome FROM card_expenses e LEFT JOIN categories c ON c.id = e.categoria_id ORDER BY e.rowid`)
        .map((l) => l.map((v, i) => (i !== 8 || v === null ? v : (grupos.includes(v) || grupos.push(v), grupos.indexOf(v)))))
    }
    const passos = ROTEIRO.map((passo) => {
      const linha = (nome, mes) => db.exec('SELECT id, grupo_parcelamento_id FROM card_expenses WHERE estabelecimento = ? AND invoice_mes >= ? ORDER BY invoice_mes LIMIT 1', [nome, mes])[0]
      if (passo.aprende) repos.setExpenseCategory(linha(passo.aprende[0], '')[0], categoria(passo.aprende[1]))
      else if (passo.exclui) repos.deleteGroupFrom(linha(...passo.exclui)[1], passo.exclui[1])
      else repos.addPurchase({ cardId, descricao: null, dataCompra: null, parcelas: null, recorrente: false, ...passo, categoriaId: categoria(passo.categoria) })
      return { ...passo, linhas: linhas() }
    })
    writeFileSync(arquivo, JSON.stringify(passos, null, 1) + '\n')
    db.exec('DELETE FROM card_expenses')
    repos.addPurchase({ cardId, estabelecimento: 'Loja Fictícia', descricao: null, dataCompra: null, valorParcela: 12_300, primeiraFatura: '2026-12', parcelas: { inicio: 1, total: 3 }, recorrente: false })
    const doMes = (lista, [descricao]) => lista.find((x) => x.descricao === descricao)
    const verMeses = () => MESES_FECHAMENTO.map((mes) => {
      repos.ensureMonthInstances(mes)
      repos.ensureMonthIncomes(mes)
      const nome = (a, b) => (a[0] < b[0] ? -1 : 1)
      return {
        contas: repos.listInstances(mes).map((i) => [i.descricao, i.valorConfirmado ?? i.valorPrevisto, i.vencimento, i.status, i.valorVariavel]).sort(nome),
        receitas: repos.listIncomes(mes).map((i) => [i.descricao, i.valorEfetivo ?? i.valorPrevisto, i.valorEfetivo != null, i.valorVariavel]).sort(nome),
        fatura: [repos.cardTotalsByMonth(mes).get(cardId) ?? 0, repos.invoiceStatusMap(mes).get(cardId)?.status === 'paga'],
        comprometido: analises.monthCommitment(mes),
      }
    })
    const fechamento = ROTEIRO_FECHAMENTO.map((passo) => {
      const [tipo, a] = Object.entries(passo)[0]
      const conta = () => doMes(repos.listInstances(a[1]), a)
      if (tipo === 'conta') repos.saveProvisioned({ accountId: null, recorrencia: 'mensal', ...a })
      else if (tipo === 'avulsa') repos.addOneOffExpense(...a)
      else if (tipo === 'receita') repos.saveIncome(a)
      else if (tipo === 'confirmaConta') repos.confirmInstanceValue(conta().id, a[2])
      else if (tipo === 'pagaConta') repos.setInstanceStatus(conta().id, a[2] ? 'pago' : 'previsto')
      else if (tipo === 'recebe') repos.confirmIncome(doMes(repos.listIncomes(a[1]), a).id, a[2])
      else if (tipo === 'pagaFatura') repos.setInvoicePaid(cardId, a[0], true, repos.cardTotalsByMonth(a[0]).get(cardId))
      else if (tipo === 'encerraConta') repos.endProvisioned(conta().provisionedId, a[1])
      else if (tipo === 'encerraReceita') repos.removeIncome(doMes(repos.listIncomes(a[1]), a))
      else throw new Error(tipo)
      return { ...passo, meses: verMeses() }
    })
    const passo = (p) => ' ' + JSON.stringify(p)
    writeFileSync(arquivo.replace(/\.json$/, '-fechamento.json'), `[\n${fechamento.map(passo).join(',\n')}\n]\n`)
    // Patrimônio, metas e simulador, repetidos em cofre/tests/patrimonio.rs.
    await db.createDatabase()
    const cartao = (nome, limiteTotal, diaFechamento, diaVencimento, melhorDiaCompra) => repos.saveCard({ nome, emissor: 'outro', bandeira: null, final: null, limiteTotal, limiteDisponivel: null, diaVencimento, melhorDiaCompra, diaFechamento })
    const azul = cartao('Cartão Azul', 800_000, 25, 5, 26)
    cartao('Cartão Verde', null, 3, 10, null)
    repos.addPurchase({ cardId: azul, estabelecimento: 'Notebook Fictício', descricao: null, dataCompra: null, valorParcela: 41_990, primeiraFatura: '2027-01', parcelas: { inicio: 1, total: 10 }, recorrente: false })
    repos.saveProvisioned({ accountId: null, recorrencia: 'mensal', descricao: 'Aluguel Exemplo', valorPrevisto: 165_000, diaVencimento: 10, valorVariavel: false, mesInicio: '2026-12', mesFim: null })
    repos.addOneOffExpense('2026-12', 'Reforma Modelo', 300_000, '2026-12-18')
    repos.saveIncome({ descricao: 'Salário Fictício', valorPrevisto: 400_000, mesRef: '2026-12', recorrente: true, valorVariavel: false })
    repos.saveAccount({ banco: 'Banco Exemplo', apelido: null, saldo: 150_000, limiteChequeEspecial: null })
    repos.saveAccount({ banco: 'Banco Modelo', apelido: null, saldo: -20_000, limiteChequeEspecial: 50_000 })
    const investimento = (instituicao, valorAportado, valorAtual) => repos.saveInvestment({ instituicao, tipo: 'renda_fixa', indexador: null, valorAportado, valorAtual, dataAporte: null, dataPrevistaResgate: null, observacao: null })
    const tesouro = investimento('Tesouro Inventado', 1_000_000, 1_100_005), cdb = investimento('CDB Fictício', 500_000, null)
    const viagem = repos.saveGoal({ descricao: 'Viagem Exemplo', valorAlvo: 900_000, dataAlvo: '2027-07-31' })
    const carro = repos.saveGoal({ descricao: 'Carro Modelo', valorAlvo: 3_000_000, dataAlvo: '2028-12-31' })
    const recusas = [[viagem, tesouro, 50], [carro, tesouro, 60], [carro, tesouro, 33], [carro, cdb, 100]].map((l) => repos.linkGoalInvestment(...l) !== null)
    const simulacao = analises.simulatePurchase(250_000, 3)
    writeFileSync(arquivo.replace(/\.json$/, '-patrimonio.json'), JSON.stringify({
      patrimonio: analises.netWorth(),
      disponivelParaReserva: analises.emergencyReserve().disponivel,
      recusas,
      metas: repos.listGoals().map((g) => [g.descricao, g.valorAlcancado]),
      sobraMedia: simulacao.sobraMediaMensal,
      cartoes: simulacao.cards.map((c) => [c.nome, c.faturaSeComprarHoje, c.diasAteVencimento, c.faturaSeEsperarMelhorDia]),
      juntar: [100_000, 1_000_000, 2_500_000].map((v) => { const p = analises.planSavings(v); return [v, p.mesInicio, p.mesConclusao] }),
    }, null, 1) + '\n')
    // Importação, repetida em cofre/tests/importar.rs.
    const [faturas, extratos, conciliar, importarExtrato, planilhas] = await Promise.all(
      ['statements/parsers', 'statements/accountStatement', 'statements/reconcile', 'statements/accountImport', 'importer'].map((m) => mod(`/src/lib/${m}.ts`)))
    const lerDoc = (nome) => {
      const texto = DOCUMENTOS[nome], kind = nome.split('.')[1], linhas = kind === 'csv' ? texto.split('\n').filter((l) => l.trim()) : texto.split('\n')
      const doc = { kind, fileName: nome, pages: [linhas], fullText: texto }
      return nome.startsWith('conta') ? extratos.parseAccountStatement(doc) : faturas.parseStatement(doc)
    }
    const documentos = Object.entries(DOCUMENTOS).map(([nome, texto]) => {
      const e = lerDoc(nome)
      const lido = nome.startsWith('conta')
        ? { banco: e.bank, periodo: [e.dtStart, e.dtEnd], saldo: [e.ledgerBal, e.ledgerBalDate], linhas: e.transactions.map((t) => [t.data, t.descricao, t.valor, t.tipo, t.fitid, t.saldoApos, t.suspeito, t.dedupKey]) }
        : { banco: e.bank, finais: e.cardFinals, vencimento: e.vencimento, total: e.totalFatura, limite: [e.limiteTotal, e.limiteDisponivel], dias: [e.melhorDiaCompra, e.diaFechamento],
            linhas: e.transactions.map((t) => [t.data, t.descricao, t.valor, t.parcelaNum, t.parcelaTotal, t.tipo, t.cartaoFinal]) }
      return { nome, texto, lido }
    })
    await db.createDatabase()
    repos.ensureDefaultCategories()
    const roxo = repos.saveCard({ nome: 'Cartão Roxo', emissor: 'nubank', bandeira: null, final: null, limiteTotal: null, limiteDisponivel: null, diaVencimento: null, melhorDiaCompra: null, diaFechamento: null })
    const lancado = (estabelecimento, valorParcela, dataCompra, primeiraFatura = '2027-01', parcelas = null) => repos.addPurchase({ cardId: roxo, estabelecimento, descricao: null, dataCompra, valorParcela, primeiraFatura, parcelas, recorrente: false })
    lancado('Mercado', 18_740, '2026-12-02')
    lancado('Notebook', 41_990, null, '2026-11', { inicio: 1, total: 10 })
    lancado('Presente Inventado', 9_900, '2026-12-19')
    conciliar.applyPlan(conciliar.buildPlan(lerDoc('nubank.pdf'), roxo, '2027-01', 'arquivo-a'))
    const contaInter = repos.saveAccount({ banco: 'Inter', apelido: null, saldo: 0, limiteChequeEspecial: null })
    for (const n of ['conta.ofx', 'conta-inter.csv']) importarExtrato.applyAccountImport(importarExtrato.buildAccountImportPlan(contaInter, lerDoc(n), n))
    const gravado = {
      gastos: db.exec(`SELECT invoice_mes, estabelecimento, descricao, data_compra, valor_parcela, parcela_num, parcela_total, origem, CASE WHEN invoice_mes = '2027-01' THEN status_conciliacao END,
        (SELECT COUNT(*) FROM card_expenses b WHERE b.grupo_parcelamento_id = a.grupo_parcelamento_id) FROM card_expenses a ORDER BY invoice_mes, estabelecimento`),
      faturas: db.exec('SELECT mes_ref, status, total_fatura, vencimento FROM invoices'),
      cartao: db.exec('SELECT emissor, final, limite_total, limite_disponivel, melhor_dia_compra, dia_fechamento, dia_vencimento, dados_fatura_mes FROM cards')[0],
      movimentos: db.exec('SELECT mes_ref, data, descricao, valor, tipo, fitid, dedup_key, saldo_apos, suspeito, origem FROM account_transactions ORDER BY data, dedup_key'),
      extratos: db.exec('SELECT mes_ref, dt_start, dt_end, completo, saldo, saldo_data FROM account_statements ORDER BY mes_ref'),
      conta: db.exec('SELECT saldo, saldo_data FROM accounts')[0],
    }
    const abas = []
    for (const [nome, folhas] of Object.entries(PLANILHAS)) {
      await db.createDatabase()
      repos.ensureDefaultCategories()
      const livro = XLSX.utils.book_new()
      for (const [aba, linhas] of folhas) XLSX.utils.book_append_sheet(livro, XLSX.utils.aoa_to_sheet(linhas), aba)
      planilhas.applyImport(await planilhas.parseWorkbook(XLSX.write(livro, { type: 'array', bookType: 'xlsx' })))
      abas.push({ nome, abas: folhas, gravado: {
        cartoes: db.exec('SELECT nome, final, limite_total, dia_vencimento, melhor_dia_compra FROM cards ORDER BY nome'),
        gastos: db.exec(`SELECT invoice_mes, estabelecimento, e.descricao, data_compra, valor_parcela, parcela_num, parcela_total, valor_total_compra, recorrente, origem, status_conciliacao, k.nome,
          (SELECT COUNT(*) FROM card_expenses b WHERE b.grupo_parcelamento_id = e.grupo_parcelamento_id) FROM card_expenses e LEFT JOIN categories k ON k.id = categoria_id ORDER BY 1, 2`),
        bancos: db.exec('SELECT banco, apelido, saldo, limite_cheque_especial FROM accounts'),
        series: db.exec('SELECT descricao, valor_previsto, dia_vencimento, recorrencia, valor_variavel, requer_confirmacao, ativo, (SELECT banco FROM accounts WHERE id = account_id) FROM provisioned_expenses ORDER BY descricao'),
        contas: db.exec('SELECT mes_ref, descricao, valor_previsto, vencimento, status, provisioned_id IS NOT NULL FROM expense_instances ORDER BY 1, 2'),
        receitas: db.exec('SELECT mes_ref, descricao, valor_previsto, valor_efetivo FROM incomes'),
        investimentos: db.exec('SELECT instituicao, tipo, indexador, valor_aportado, valor_atual, data_aporte, data_prevista_resgate FROM investments'),
      } })
    }
    const item = (l) => l.map((x) => '  ' + JSON.stringify(x)).join(',\n')
    writeFileSync(arquivo.replace(/\.json$/, '-importacao.json'), `{"documentos": [\n${item(documentos)}\n],\n"gravado": ${JSON.stringify(gravado)},\n"planilhas": [\n${item(abas)}\n]}\n`)
    console.log(`Referência: ${passos.length} passos de lançamento e ${fechamento.length} de fechamento`)
  } else throw new Error('ação desconhecida')
} catch (e) { console.error(e); codigo = 1 } finally { await servidor.close(); rmSync(cacheDir, { recursive: true, force: true }) }
process.exit(codigo)
