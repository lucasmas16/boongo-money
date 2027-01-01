/**
 * Stack de auto-teste (apenas DEV): exercita cada feature pelas funções reais e confere o
 * reflexo nos boards (analytics). Roda dentro de uma transação BEGIN/ROLLBACK, então não
 * altera dados reais — pode ser executada com qualquer cofre aberto ou nenhum.
 * Exposta como `window.__bgm.selfTest()`. Para cobrir uma feature nova, adicione um caso aqui.
 */
import { assertDatabaseIntegrity, closeDatabase, createDatabase, exec, isOpen, transaction } from '../db/database'
import { emergencyReserve, monthCommitment, netWorth, planSavings, simulatePurchase } from '../data/analytics'
import {
  accountMonthSummary,
  addPurchase,
  allocatedPercent,
  committedAfter,
  deleteAccount,
  deleteCard,
  listAccountTransactions,
  confirmIncome,
  confirmInstanceValue,
  ensureMonthIncomes,
  ensureMonthInstances,
  linkGoalInvestment,
  listGoals,
  listIncomes,
  listInstances,
  processedInvoice,
  removeIncome,
  saveAccount,
  saveCard,
  saveGoal,
  saveIncome,
  saveInvestment,
  saveProvisioned,
  setInstanceStatus,
  variableConfirmTarget,
} from '../data/repos'
import { assertByteLengthWithinLimit, MAX_STATEMENT_BYTES, MAX_WORKBOOK_BYTES } from './fileLimits'
import { addMonths, currentMonth } from './months'
import { applyPlan, buildPlan } from './statements/reconcile'
import { parseStatement } from './statements/parsers'
import { parseAccountStatement } from './statements/accountStatement'
import { applyAccountImport, buildAccountImportPlan } from './statements/accountImport'
import type { ExtractedDoc, ParsedStatement } from './statements/types'

interface Case {
  name: string
  ok: boolean
  detail: string
}

export interface SelfTestReport {
  passed: number
  failed: number
  cases: Case[]
}

export async function runSelfTest(): Promise<SelfTestReport> {
  const hadDb = isOpen()
  if (!hadDb) await createDatabase()

  const cases: Case[] = []
  const check = (name: string, cond: boolean, detail = '') => cases.push({ name, ok: !!cond, detail })

  exec('BEGIN')
  try {
    const M0 = currentMonth()
    const M1 = addMonths(M0, 1)
    const M2 = addMonths(M0, 2)

    // ---------- Limites de arquivos não confiáveis ----------
    let workbookLimitRejected = false
    let statementLimitRejected = false
    try {
      assertByteLengthWithinLimit(MAX_WORKBOOK_BYTES + 1, MAX_WORKBOOK_BYTES, 'A planilha')
    } catch {
      workbookLimitRejected = true
    }
    try {
      assertByteLengthWithinLimit(MAX_STATEMENT_BYTES + 1, MAX_STATEMENT_BYTES, 'O arquivo')
    } catch {
      statementLimitRejected = true
    }
    check('Planilha acima do limite é bloqueada antes do parser', workbookLimitRejected)
    check('PDF/OFX/CSV acima do limite é bloqueado antes do parser', statementLimitRejected)

    // ---------- Integridade e atomicidade do banco ----------
    assertDatabaseIntegrity()
    check('SQLite quick_check confirma integridade', exec('PRAGMA quick_check')[0]?.[0] === 'ok')
    check('SQLite mantém chaves estrangeiras ativas', exec('PRAGMA foreign_keys')[0]?.[0] === 1)
    const foreignKeyProblems = exec('PRAGMA foreign_key_check')
    check('SQLite não contém relações órfãs', foreignKeyProblems.length === 0, JSON.stringify(foreignKeyProblems.slice(0, 3)))
    const auditBeforeRollback = exec('SELECT COUNT(*) FROM audit_log')[0][0] as number
    try {
      transaction(() => {
        exec(
          "INSERT INTO audit_log (ts, entidade, entidade_id, acao, payload) VALUES (?, 'selftest', NULL, 'insert', NULL)",
          [new Date().toISOString()],
        )
        throw new Error('rollback esperado')
      })
    } catch {
      // esperado: a linha criada dentro do savepoint não pode sobreviver
    }
    check(
      'Transação aninhada reverte integralmente em falha',
      (exec('SELECT COUNT(*) FROM audit_log')[0][0] as number) === auditBeforeRollback,
    )

    // ---------- Despesas recorrentes ----------
    let base = monthCommitment(M0).recorrentes
    const pdFixa = saveProvisioned({
      descricao: 'ST Aluguel', accountId: null, valorPrevisto: 200000, diaVencimento: 10,
      recorrencia: 'mensal', valorVariavel: false, mesInicio: M0, mesFim: null,
    })
    ensureMonthInstances(M0)
    check('Despesa recorrente reflete no comprometido (+2000)', monthCommitment(M0).recorrentes - base === 200000, `Δ=${monthCommitment(M0).recorrentes - base}`)

    const pdVar = saveProvisioned({
      descricao: 'ST Luz', accountId: null, valorPrevisto: 30000, diaVencimento: 15,
      recorrencia: 'mensal', valorVariavel: true, mesInicio: M0, mesFim: null,
    })
    ensureMonthInstances(M0)
    base = monthCommitment(M0).recorrentes
    const tgt = variableConfirmTarget(pdVar)
    check('variableConfirmTarget encontra o mês alvo', !!tgt, String(tgt?.mesRef))
    if (tgt) confirmInstanceValue(tgt.instanceId, 40000)
    check('Confirmar variável atualiza o board (+100)', monthCommitment(M0).recorrentes - base === 10000, `Δ=${monthCommitment(M0).recorrentes - base}`)

    base = monthCommitment(M0).recorrentes
    const inst0 = listInstances(M0).find((i) => i.provisionedId === pdFixa)
    if (inst0) setInstanceStatus(inst0.id, 'pago')
    check('Marcar paga mantém o valor no comprometido', monthCommitment(M0).recorrentes === base, `Δ=${monthCommitment(M0).recorrentes - base}`)

    // ---------- Cartão de crédito ----------
    const card = saveCard({
      nome: 'ST Card', emissor: 'nubank', bandeira: null, final: '1234', limiteTotal: 1000000, limiteDisponivel: null,
      diaVencimento: 10, melhorDiaCompra: 21, diaFechamento: 20,
    })
    base = monthCommitment(M0).cartoes
    const dBase = netWorth().divida
    addPurchase({ cardId: card, estabelecimento: 'ST Loja', descricao: null, dataCompra: `${M0}-05`, valorParcela: 50000, primeiraFatura: M0, parcelas: null, recorrente: false })
    check('Cartão à vista reflete em cartões (+500)', monthCommitment(M0).cartoes - base === 50000, `Δ=${monthCommitment(M0).cartoes - base}`)
    check('Cartão à vista entra na dívida (+500)', netWorth().divida - dBase === 50000, `Δ=${netWorth().divida - dBase}`)

    const c0 = monthCommitment(M0).cartoes
    const c1 = monthCommitment(M1).cartoes
    const c2 = monthCommitment(M2).cartoes
    const ca = committedAfter(card, M0)
    addPurchase({ cardId: card, estabelecimento: 'ST Parcelado', descricao: null, dataCompra: `${M0}-06`, valorParcela: 10000, primeiraFatura: M0, parcelas: { inicio: 1, total: 3 }, recorrente: false })
    check('Parcelado 3x: 1ª parcela no mês atual', monthCommitment(M0).cartoes - c0 === 10000, `Δ=${monthCommitment(M0).cartoes - c0}`)
    check('Parcelado 3x: 2ª parcela em M1', monthCommitment(M1).cartoes - c1 === 10000, `Δ=${monthCommitment(M1).cartoes - c1}`)
    check('Parcelado 3x: 3ª parcela em M2', monthCommitment(M2).cartoes - c2 === 10000, `Δ=${monthCommitment(M2).cartoes - c2}`)
    check('committedAfter soma as parcelas futuras (+200)', committedAfter(card, M0) - ca === 20000, `Δ=${committedAfter(card, M0) - ca}`)

    // categoria escolhida no momento do cadastro da compra é gravada
    exec("INSERT INTO categories (id, nome) VALUES ('cat-st', 'ST Lazer')")
    addPurchase({ cardId: card, estabelecimento: 'ST Cinema', descricao: null, dataCompra: `${M0}-07`, valorParcela: 5000, primeiraFatura: M0, parcelas: null, recorrente: false, categoriaId: 'cat-st' })
    const catRow = exec("SELECT categoria_id FROM card_expenses WHERE estabelecimento = 'ST Cinema'")[0]
    check('Categoria escolhida no cadastro da compra é gravada', catRow?.[0] === 'cat-st', String(catRow?.[0]))

    // ---------- Receitas ----------
    base = monthCommitment(M0).receitaPrevista
    const incId = saveIncome({ descricao: 'ST Extra', mesRef: M0, valorPrevisto: 500000, recorrente: false })
    check('Receita avulsa reflete na receita prevista (+5000)', monthCommitment(M0).receitaPrevista - base === 500000, `Δ=${monthCommitment(M0).receitaPrevista - base}`)

    base = monthCommitment(M0).receitaPrevista
    confirmIncome(incId, 520000)
    check('Confirmar receita atualiza o efetivo (+200)', monthCommitment(M0).receitaPrevista - base === 20000, `Δ=${monthCommitment(M0).receitaPrevista - base}`)

    const r1 = monthCommitment(M1).receitaPrevista
    saveIncome({ descricao: 'ST Salario', mesRef: M0, valorPrevisto: 700000, recorrente: true })
    check('Receita recorrente projeta em M1 (+7000)', monthCommitment(M1).receitaPrevista - r1 === 700000, `Δ=${monthCommitment(M1).receitaPrevista - r1}`)
    ensureMonthIncomes(M1)
    check('Receita recorrente materializa em M1', listIncomes(M1).some((i) => i.descricao === 'ST Salario'))

    // receita variável: NÃO é confirmada automaticamente (pede confirmação do recebido)
    saveIncome({ descricao: 'ST Freela', mesRef: M0, valorPrevisto: 300000, recorrente: false, valorVariavel: true })
    const freela = listIncomes(M0).find((i) => i.descricao === 'ST Freela')
    check('Receita variável avulsa entra sem confirmação', !!freela && freela.valorVariavel && freela.valorEfetivo == null)

    // receita fixa do mês atual já chega confirmada (sem confirmação manual)
    saveIncome({ descricao: 'ST Fixa', mesRef: M0, valorPrevisto: 100000, recorrente: false, valorVariavel: false })
    const fixa = listIncomes(M0).find((i) => i.descricao === 'ST Fixa')
    check('Receita fixa avulsa já chega confirmada no previsto', fixa?.valorEfetivo === 100000, `=${fixa?.valorEfetivo}`)

    // recorrente com prazo final: materializa na vigência e para depois do prazo
    saveIncome({ descricao: 'ST Bolsa', mesRef: M0, valorPrevisto: 50000, recorrente: true, valorVariavel: false, mesFim: M1 })
    ensureMonthIncomes(M1)
    ensureMonthIncomes(M2)
    check('Recorrente com prazo: materializa dentro da vigência (M1)', listIncomes(M1).some((i) => i.descricao === 'ST Bolsa'))
    check('Recorrente com prazo: não materializa após o prazo (M2)', !listIncomes(M2).some((i) => i.descricao === 'ST Bolsa'))

    // remover recorrente: o mês pedido sai MESMO já confirmado; futuros não confirmados saem junto
    const sal0 = listIncomes(M0).find((i) => i.descricao === 'ST Salario')
    const salM1Antes = listIncomes(M1).some((i) => i.descricao === 'ST Salario')
    check('Receita fixa do mês atual está confirmada antes de remover', sal0?.valorEfetivo != null)
    if (sal0) removeIncome(sal0)
    check('Remover recorrente exclui o mês pedido mesmo confirmado (M0)', !listIncomes(M0).some((i) => i.descricao === 'ST Salario'))
    check('Remover recorrente elimina os meses futuros não confirmados (M1)', salM1Antes && !listIncomes(M1).some((i) => i.descricao === 'ST Salario'))

    // remover recorrente: recebimento JÁ CONFIRMADO em mês futuro é mantido (histórico)
    saveIncome({ descricao: 'ST Bonus', mesRef: M0, valorPrevisto: 100000, recorrente: true })
    ensureMonthIncomes(M1)
    ensureMonthIncomes(M2)
    const bonusM1 = listIncomes(M1).find((i) => i.descricao === 'ST Bonus')
    if (bonusM1) confirmIncome(bonusM1.id, 110000)
    const bonusM0 = listIncomes(M0).find((i) => i.descricao === 'ST Bonus')
    if (bonusM0) removeIncome(bonusM0)
    check('Remover recorrente: futuro já confirmado é mantido (M1)', listIncomes(M1).find((i) => i.descricao === 'ST Bonus')?.valorEfetivo === 110000)
    check('Remover recorrente: futuro não confirmado sai (M2)', !listIncomes(M2).some((i) => i.descricao === 'ST Bonus'))
    ensureMonthIncomes(M2)
    check('Remover recorrente: série encerrada não rematerializa', !listIncomes(M2).some((i) => i.descricao === 'ST Bonus'))

    // ---------- Investimentos ----------
    base = netWorth().investimentos
    const inv = saveInvestment({ instituicao: 'ST CDB', tipo: 'renda_fixa', indexador: null, valorAportado: 1000000, valorAtual: 1000000, dataAporte: null, dataPrevistaResgate: null, observacao: null })
    check('Investimento reflete no patrimônio (+10000)', netWorth().investimentos - base === 1000000, `Δ=${netWorth().investimentos - base}`)

    // ---------- Metas + vínculo + limite ----------
    const erLivreBase = emergencyReserve().investimentosLivres
    const goal = saveGoal({ descricao: 'ST Meta', valorAlvo: 2000000, dataAlvo: null })
    const err1 = linkGoalInvestment(goal, inv, 50)
    check('Vincular 50% do investimento sem erro', err1 === null, String(err1))
    const g = listGoals().find((x) => x.id === goal)
    check('Meta: valorAlcançado = 50% do investimento (5000)', g?.valorAlcancado === 500000, `=${g?.valorAlcancado}`)
    const goal2 = saveGoal({ descricao: 'ST Meta2', valorAlvo: 1000000, dataAlvo: null })
    const err2 = linkGoalInvestment(goal2, inv, 60)
    check('Limite 100%: vincular 60% além do livre é bloqueado', err2 !== null, String(err2))
    check('allocatedPercent reflete os 50% já alocados', allocatedPercent(inv) === 50, `=${allocatedPercent(inv)}`)
    check('Reserva: dinheiro de meta sai dos investimentos livres (−5000)', erLivreBase - emergencyReserve().investimentosLivres === 500000, `Δ=${erLivreBase - emergencyReserve().investimentosLivres}`)

    // ---------- Conta entra na reserva ----------
    const cBase = emergencyReserve().contas
    saveAccount({ banco: 'ST Banco', apelido: null, saldo: 400000, limiteChequeEspecial: null })
    check('Conta entra na reserva disponível (+4000)', emergencyReserve().contas - cBase === 400000, `Δ=${emergencyReserve().contas - cBase}`)

    // ---------- Posso comprar (simulador + plano) ----------
    const sim = simulatePurchase(120000, 3)
    check('Simulador: parcela = valor / nº de parcelas', sim.valorParcela === 40000, `=${sim.valorParcela}`)
    check('Simulador: lista os cartões', sim.cards.length >= 1, `n=${sim.cards.length}`)
    const plan = planSavings(60000)
    check('Plano de poupança retorna status e aporte', typeof plan.status === 'string' && plan.aporteMedio >= 0, `${plan.status} aporte=${plan.aporteMedio}`)
    const goal3 = saveGoal({ descricao: 'ST Compra->Meta', valorAlvo: 60000, dataAlvo: null })
    check('Converter compra em meta cria a meta', listGoals().some((x) => x.id === goal3))

    // ---------- Conciliação de fatura: mesclagem por data divergente ----------
    addPurchase({ cardId: card, estabelecimento: 'ST Manual', descricao: 'minha nota', dataCompra: `${M0}-01`, valorParcela: 12345, primeiraFatura: M0, parcelas: null, recorrente: false })
    const stmt: ParsedStatement = {
      bank: 'nubank', cardFinals: ['1234'], vencimento: `${M0}-25`, mesRef: M0, totalFatura: 12345,
      limiteTotal: null, limiteDisponivel: null, melhorDiaCompra: null, diaFechamento: null, warnings: [],
      transactions: [{ data: `${M0}-20`, descricao: 'LOJA OFICIAL', valor: 12345, parcelaNum: null, parcelaTotal: null, tipo: 'compra', cartaoFinal: null }],
    }
    const recPlan = buildPlan(stmt, card, M0, `sthash-${Math.random()}`)
    const mr = recPlan.rows.find((row) => row.tx.valor === 12345)
    check('Conciliação: valor igual + data divergente vira candidato a mesclar', !!mr?.mergeCandidate)
    const res = applyPlan(recPlan)
    check('Conciliação: mesclagem aplicada (merged=1)', res.merged === 1, `merged=${res.merged}`)
    check('Fatura marcada como processada após importar (flag)', !!processedInvoice(card, M0), JSON.stringify(processedInvoice(card, M0)))
    const mergedEstab = exec('SELECT estabelecimento FROM card_expenses WHERE id = ?', [mr?.mergeCandidate?.id ?? ''])[0]?.[0]
    check('Conciliação: estabelecimento passa a ser o da fatura', mergedEstab === 'LOJA OFICIAL', String(mergedEstab))

    // ---------- Vínculo do cartão pela fatura (emissor + final + dados a partir do mês) ----------
    const card2 = saveCard({
      nome: 'ST Card2', emissor: null, bandeira: null, final: null, limiteTotal: null, limiteDisponivel: null,
      diaVencimento: null, melhorDiaCompra: null, diaFechamento: null,
    })
    const stmt2: ParsedStatement = {
      bank: 'itau', cardFinals: ['9999'], vencimento: `${M0}-10`, mesRef: M0, totalFatura: 5000,
      limiteTotal: 800000, limiteDisponivel: null, melhorDiaCompra: null, diaFechamento: 12, warnings: [],
      transactions: [{ data: `${M0}-03`, descricao: 'ITAU LOJA', valor: 5000, parcelaNum: null, parcelaTotal: null, tipo: 'compra', cartaoFinal: null }],
    }
    applyPlan(buildPlan(stmt2, card2, M0, `sthash2-${Math.random()}`))
    const cardLink = exec('SELECT emissor, final, limite_total, dia_fechamento, dados_fatura_mes FROM cards WHERE id = ?', [card2])[0]
    check('Fatura vincula o emissor ao cartão (itau)', cardLink?.[0] === 'itau', String(cardLink?.[0]))
    check('Fatura grava o final lido no cartão (9999)', cardLink?.[1] === '9999', String(cardLink?.[1]))
    check('Fatura atualiza limite e fechamento do cartão', cardLink?.[2] === 800000 && cardLink?.[3] === 12, `lim=${cardLink?.[2]} fech=${cardLink?.[3]}`)

    // fatura mais ANTIGA não pode rebaixar os dados (válidos a partir do mês da fatura)
    const stmtVelha: ParsedStatement = {
      bank: 'itau', cardFinals: ['9999'], vencimento: `${addMonths(M0, -2)}-10`, mesRef: addMonths(M0, -2), totalFatura: 4000,
      limiteTotal: 100000, limiteDisponivel: null, melhorDiaCompra: null, diaFechamento: 5, warnings: [],
      transactions: [{ data: `${addMonths(M0, -2)}-03`, descricao: 'ITAU VELHO', valor: 4000, parcelaNum: null, parcelaTotal: null, tipo: 'compra', cartaoFinal: null }],
    }
    applyPlan(buildPlan(stmtVelha, card2, addMonths(M0, -2), `sthash3-${Math.random()}`))
    const cardLinkVelha = exec('SELECT limite_total, dia_fechamento FROM cards WHERE id = ?', [card2])[0]
    check('Fatura antiga não rebaixa limite/fechamento do cartão', cardLinkVelha?.[0] === 800000 && cardLinkVelha?.[1] === 12, `lim=${cardLinkVelha?.[0]} fech=${cardLinkVelha?.[1]}`)

    // ---------- OFX de fatura de cartão (universal) ----------
    const ofxCard = [
      'OFXHEADER:100',
      '<OFX><SIGNONMSGSRSV1><SONRS><FI><ORG>NU PAGAMENTOS S.A.</ORG><FID>260</FID></FI></SONRS></SIGNONMSGSRSV1>',
      '<CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CURDEF>BRL</CURDEF>',
      '<CCACCTFROM><ACCTID>uuid-123</ACCTID></CCACCTFROM><BANKTRANLIST>',
      '<DTSTART>20260527000000[-3:BRT]</DTSTART><DTEND>20260626000000[-3:BRT]</DTEND>',
      '<STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20260610000000[-3:BRT]</DTPOSTED><TRNAMT>-100.00</TRNAMT><FITID>a1</FITID><MEMO>Loja X - Parcela 1/3</MEMO></STMTTRN>',
      '<STMTTRN><TRNTYPE>CREDIT</TRNTYPE><DTPOSTED>20260529000000[-3:BRT]</DTPOSTED><TRNAMT>50.00</TRNAMT><FITID>a2</FITID><MEMO>Pagamento recebido</MEMO></STMTTRN>',
      '</BANKTRANLIST><LEDGERBAL><BALAMT>-50.00</BALAMT><DTASOF>20260626000000[-3:BRT]</DTASOF></LEDGERBAL>',
      '</CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>',
    ].join('\n')
    const ofxCardDoc: ExtractedDoc = { kind: 'ofx', fileName: 'nu.ofx', pages: [ofxCard.split('\n')], fullText: ofxCard }
    const cardSt = parseStatement(ofxCardDoc)
    check('OFX cartão: banco detectado pelo ORG (nubank)', cardSt.bank === 'nubank', String(cardSt.bank))
    const compra = cardSt.transactions.find((t) => t.descricao.includes('Loja X'))
    check('OFX cartão: compra (débito) vira valor positivo', compra?.valor === 10000, `=${compra?.valor}`)
    check('OFX cartão: parcela extraída do memo (1/3)', compra?.parcelaNum === 1 && compra?.parcelaTotal === 3, `${compra?.parcelaNum}/${compra?.parcelaTotal}`)
    const pgto = cardSt.transactions.find((t) => t.tipo === 'pagamento')
    check('OFX cartão: pagamento (crédito) vira valor negativo', pgto?.valor === -5000, `=${pgto?.valor}`)
    check('OFX cartão: total = soma das compras', cardSt.totalFatura === 10000, `=${cardSt.totalFatura}`)

    // Dados abaixo inteiramente sintéticos, sem vínculo com contas ou pessoas reais.
    // ---------- OFX de extrato de conta (universal): dedup + saldo + mês pendente ----------
    const ofxAcct = [
      'OFXHEADER:100',
      '<OFX><SIGNONMSGSRSV1><SONRS><FI><ORG>Banco Intermedium S/A</ORG><FID>077</FID></FI></SONRS></SIGNONMSGSRSV1>',
      '<BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>BRL</CURDEF>',
      '<BANKACCTFROM><BANKID>077</BANKID><ACCTID>0000001</ACCTID><ACCTTYPE>CHECKING</ACCTTYPE></BANKACCTFROM><BANKTRANLIST>',
      '<DTSTART>20240601</DTSTART><DTEND>20240615</DTEND>',
      '<STMTTRN><TRNTYPE>CREDIT</TRNTYPE><DTPOSTED>20240610</DTPOSTED><TRNAMT>1200.00</TRNAMT><FITID>b1</FITID><MEMO>Pix recebido</MEMO></STMTTRN>',
      '<STMTTRN><TRNTYPE>PAYMENT</TRNTYPE><DTPOSTED>20240612</DTPOSTED><TRNAMT>-12.00</TRNAMT><FITID>b2</FITID><MEMO>Seguro Cartao Protegido</MEMO></STMTTRN>',
      '</BANKTRANLIST><LEDGERBAL><BALAMT>1188.00</BALAMT><DTASOF>20240615</DTASOF></LEDGERBAL>',
      '</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
    ].join('\n')
    const ofxAcctDoc: ExtractedDoc = { kind: 'ofx', fileName: 'inter.ofx', pages: [ofxAcct.split('\n')], fullText: ofxAcct }
    const acct = saveAccount({ banco: 'ST Extrato', apelido: null, saldo: 0, limiteChequeEspecial: null })
    const acctSt = parseAccountStatement(ofxAcctDoc)
    check('OFX conta: saldo (LEDGERBAL) lido', acctSt.ledgerBal === 118800, `=${acctSt.ledgerBal}`)
    check('OFX conta: entrada +, saída − (sinal natural)', acctSt.transactions.find((t) => t.valor > 0)?.valor === 120000 && acctSt.transactions.find((t) => t.valor < 0)?.valor === -1200)
    check('OFX conta: lançamento de seguro marcado como suspeito', !!acctSt.transactions.find((t) => /seguro/i.test(t.descricao))?.suspeito)
    const aplan = buildAccountImportPlan(acct, acctSt, `acc-${Math.random()}`)
    check('Extrato: mês fica pendente (extrato antes do fim do mês)', aplan.months[0]?.completo === false, `completo=${aplan.months[0]?.completo}`)
    const ares = applyAccountImport(aplan)
    check('Extrato: 2 lançamentos inseridos', ares.inserted === 2, `=${ares.inserted}`)
    check('Extrato: saldo da conta atualizado pelo extrato', (exec('SELECT saldo FROM accounts WHERE id = ?', [acct])[0]?.[0]) === 118800, `=${exec('SELECT saldo FROM accounts WHERE id = ?', [acct])[0]?.[0]}`)
    check('Extrato: mês pendente registrado', (exec("SELECT completo FROM account_statements WHERE account_id = ? AND mes_ref = '2024-06'", [acct])[0]?.[0]) === 0)
    check('Extrato: transações listadas no mês', listAccountTransactions(acct, '2024-06').length === 2, `n=${listAccountTransactions(acct, '2024-06').length}`)
    check('Extrato: resumo do mês (entradas/saídas/suspeitos)', accountMonthSummary(acct, '2024-06').entradas === 120000 && accountMonthSummary(acct, '2024-06').saidas === 1200 && accountMonthSummary(acct, '2024-06').suspeitos === 1)
    // reimportar o MESMO extrato (hash diferente) não duplica — dedup por FITID
    const aplan2 = buildAccountImportPlan(acct, acctSt, `acc-${Math.random()}`)
    check('Extrato: reimport marca tudo como duplicado (dedup FITID)', aplan2.novos === 0, `novos=${aplan2.novos}`)
    check('Extrato: reimport não insere nada', applyAccountImport(aplan2).inserted === 0)

    // ---------- CSV de extrato Inter (delimitador ';' + rodapé de saldo/período) ----------
    const interCsv = [
      ' Extrato Conta Corrente ',
      'Conta ;0000001',
      'Período ;03/06/2024 a 03/07/2024',
      'Saldo ;2.500,00',
      '',
      'Data Lançamento;Histórico;Descrição;Valor;Saldo',
      '03/07/2024;Pix recebido;Pessoa Ficticia;1.200,00;2.500,00',
      '30/06/2024;Deb Cartao + Protegido;Seguro Cartao;-12,00;1.300,00',
    ].join('\n')
    const interCsvDoc: ExtractedDoc = { kind: 'csv', fileName: 'inter.csv', pages: [interCsv.split('\n')], fullText: interCsv }
    const csvSt = parseAccountStatement(interCsvDoc)
    check('CSV Inter: saldo do rodapé lido', csvSt.ledgerBal === 250000, `=${csvSt.ledgerBal}`)
    check('CSV Inter: período (dtEnd) lido', csvSt.dtEnd === '2024-07-03', String(csvSt.dtEnd))
    check('CSV Inter: entrada +, saída −', csvSt.transactions.find((t) => t.valor > 0)?.valor === 120000 && csvSt.transactions.find((t) => t.valor < 0)?.valor === -1200)
    check('CSV Inter: seguro marcado suspeito', !!csvSt.transactions.find((t) => /seguro/i.test(t.descricao))?.suspeito)

    // ---------- Inter PDF (layout jul/2026): PGTO BOLETO é despesa; créditos "+R$" fora da soma ----------
    const interPdfLines = [
      'Banco Inter',
      '1234****9999 07/07/2026 R$ 300,00',
      'CARTÃO 1234****9999',
      'Data Movimentação Beneficiário Valor',
      '10 de jun. 2026 PGTO BOLETO A VISTA LUZ - R$ 200,00',
      '10 de jun. 2026 JUROS PGTO BOLETO - R$ 30,00',
      '11 de jun. 2026 MERCADO X - R$ 120,00',
      '12 de jun. 2026 CRED COMPRA NACIONAL - + R$ 50,00',
      '12 de jun. 2026 VL FAT EF - + R$ 500,00',
      'Valor antecipado R$ 50,00',
      'Total CARTÃO 1234****9999 R$ 350,00',
    ]
    const interPdfDoc: ExtractedDoc = { kind: 'pdf', fileName: 'inter-jul.pdf', pages: [interPdfLines], fullText: interPdfLines.join('\n') }
    const interSt = parseStatement(interPdfDoc)
    const interSoma = interSt.transactions.filter((t) => t.tipo !== 'pagamento').reduce((s, t) => s + t.valor, 0)
    check('Inter PDF: banco e total do rodapé', interSt.bank === 'inter' && interSt.totalFatura === 30000, `total=${interSt.totalFatura}`)
    check('Inter PDF: PGTO BOLETO com cartão é despesa (não pagamento)', interSt.transactions.find((t) => t.descricao.includes('PGTO BOLETO A VISTA'))?.tipo === 'compra')
    check('Inter PDF: JUROS PGTO BOLETO é encargo positivo', interSt.transactions.find((t) => t.descricao.includes('JUROS PGTO'))?.tipo === 'encargo' && interSt.transactions.find((t) => t.descricao.includes('JUROS PGTO'))?.valor === 3000)
    check('Inter PDF: créditos "+R$" ficam fora da soma (pagamento)', interSt.transactions.find((t) => t.descricao.includes('VL FAT EF'))?.tipo === 'pagamento' && interSt.transactions.find((t) => t.descricao.includes('CRED COMPRA'))?.tipo === 'pagamento')
    check('Inter PDF: valor antecipado vira estorno negativo', interSt.transactions.find((t) => t.descricao.includes('antecipado'))?.valor === -5000)
    check('Inter PDF: soma das linhas fecha com o total da fatura', interSoma === 30000 && interSoma === interSt.totalFatura, `soma=${interSoma}`)

    // ---------- Regressão: reimportar a fatura após excluir/recriar o cartão ----------
    // (o dedup por hash de arquivo deve valer por arquivo+cartão, não globalmente)
    const cardA = saveCard({
      nome: 'ST ReimportA', emissor: 'nubank', bandeira: null, final: null, limiteTotal: null, limiteDisponivel: null,
      diaVencimento: null, melhorDiaCompra: null, diaFechamento: null,
    })
    const planA = buildPlan(cardSt, cardA, '2026-06', 'hash-refatura')
    const resA = applyPlan(planA)
    check('Refatura: 1ª importação insere a compra', resA.inserted === 1 && !resA.alreadyImported, `inserted=${resA.inserted}`)
    check('Refatura: mesmo arquivo no MESMO cartão não duplica', applyPlan(planA).alreadyImported === true)
    check('Refatura: excluir cartão com lançamentos arquiva', deleteCard(cardA) === 'archived')
    const cardB = saveCard({
      nome: 'ST ReimportB', emissor: 'nubank', bandeira: null, final: null, limiteTotal: null, limiteDisponivel: null,
      diaVencimento: null, melhorDiaCompra: null, diaFechamento: null,
    })
    const planB = buildPlan(cardSt, cardB, '2026-06', 'hash-refatura')
    const resB = applyPlan(planB)
    check(
      'Refatura: mesmo arquivo processa normalmente no cartão recriado',
      resB.inserted === 1 && !resB.alreadyImported,
      JSON.stringify({ inserted: resB.inserted, already: resB.alreadyImported }),
    )
    check(
      'Refatura: histórico de importação é preservado por cartão',
      (exec("SELECT COUNT(*) FROM import_batches WHERE file_hash = 'hash-refatura'")[0]?.[0] as number) === 2 &&
        exec("SELECT 1 FROM import_batches WHERE file_hash = 'hash-refatura' AND card_id = ?", [cardA]).length === 1 &&
        exec("SELECT 1 FROM import_batches WHERE file_hash = 'hash-refatura' AND card_id = ?", [cardB]).length === 1,
    )
    exec('DELETE FROM card_expenses WHERE card_id = ?', [cardB])
    check('Refatura: cartão sem lançamentos é excluído de vez', deleteCard(cardB) === 'deleted')
    check(
      'Refatura: excluir cartão limpa somente seus batches e faturas',
      (exec('SELECT COUNT(*) FROM import_batches WHERE card_id = ?', [cardB])[0][0] as number) === 0 &&
        (exec('SELECT COUNT(*) FROM invoices WHERE card_id = ?', [cardB])[0][0] as number) === 0 &&
        (exec('SELECT COUNT(*) FROM import_batches WHERE card_id = ?', [cardA])[0][0] as number) === 1,
    )

    // ---------- Regressão: reimportar o extrato após excluir/recriar a conta ----------
    const acctE = saveAccount({ banco: 'ST ReimportConta', apelido: null, saldo: 0, limiteChequeEspecial: null })
    applyAccountImport(buildAccountImportPlan(acctE, acctSt, 'hash-reextrato'))
    check('Reextrato: mesmo arquivo na MESMA conta marca já importado', buildAccountImportPlan(acctE, acctSt, 'hash-reextrato').alreadyImported === true)
    check('Reextrato: conta é excluída', deleteAccount(acctE) === true)
    check('Reextrato: excluir conta limpa os batches', (exec("SELECT COUNT(*) FROM import_batches WHERE file_hash = 'hash-reextrato'")[0][0] as number) === 0)
    const acctF = saveAccount({ banco: 'ST ReimportConta2', apelido: null, saldo: 0, limiteChequeEspecial: null })
    const fplan = buildAccountImportPlan(acctF, acctSt, 'hash-reextrato')
    check('Reextrato: mesmo arquivo processa na conta recriada', !fplan.alreadyImported && applyAccountImport(fplan).inserted === 2, `already=${fplan.alreadyImported}`)
  } finally {
    exec('ROLLBACK')
    if (!hadDb) closeDatabase()
  }

  const failed = cases.filter((c) => !c.ok)
  const report: SelfTestReport = { passed: cases.length - failed.length, failed: failed.length, cases }
  ;(window as unknown as Record<string, unknown>).__bgmTestResult = report
  return report
}
