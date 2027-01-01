/**
 * Parsers de fatura por banco — 100% locais e determinísticos.
 * Formatos suportados: Nubank (CSV e PDF), Caixa, Inter,
 * Mercado Pago e Itaú. Convenção de sinal: despesa positiva, crédito/pagamento negativo.
 */
import { ofxBank, parseOfx, type OfxStatement } from './ofx'
import { MES_ABREV, brDate, brl, type BankId, type ExtractedDoc, type ParsedStatement, type StatementTx } from './types'

const MONEY_RE = /-?\d{1,3}(?:\.\d{3})*,\d{2}/

export function detectBank(doc: ExtractedDoc): BankId | null {
  if (doc.kind === 'ofx') {
    const ofx = parseOfx(doc.fullText)
    return ofx ? (ofxBank(ofx) ?? 'outro') : null
  }
  if (doc.kind === 'csv') {
    return doc.pages[0][0]?.toLowerCase().startsWith('date,title,amount') ? 'nubank' : null
  }
  const t = doc.fullText.toLowerCase()
  if (t.includes('cartões caixa') || t.includes('cartoes caixa')) return 'caixa'
  if (t.includes('pontos loop') || t.includes('bancointer') || t.includes('banco inter')) return 'inter'
  if (t.includes('mercado pago')) return 'mercadopago'
  if (t.includes('nubank') || /fatura \d{2} (jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez) \d{4}/i.test(t)) return 'nubank'
  if (t.includes('itaú') || t.includes('itau unibanco')) return 'itau'
  return null
}

export function parseStatement(doc: ExtractedDoc): ParsedStatement {
  // OFX é padronizado e serve a qualquer emissor — trata antes dos parsers por banco
  if (doc.kind === 'ofx') {
    const ofx = parseOfx(doc.fullText)
    if (!ofx) throw new Error('Arquivo OFX inválido ou não reconhecido.')
    if (ofx.kind !== 'credit')
      throw new Error('Este OFX é de conta corrente, não de fatura de cartão. Use a aba Contas para importar extratos.')
    return parseOfxCard(ofx)
  }
  const bank = detectBank(doc)
  if (!bank) throw new Error('Banco não reconhecido. Verifique se o arquivo é uma fatura suportada.')
  switch (bank) {
    case 'nubank':
      return doc.kind === 'csv' ? parseNubankCsv(doc) : parseNubankPdf(doc)
    case 'caixa':
      return parseCaixa(doc)
    case 'inter':
      return parseInter(doc)
    case 'mercadopago':
      return parseMercadoPago(doc)
    case 'itau':
      return parseItau(doc)
    case 'outro':
      throw new Error('Para "Outro banco" só damos suporte a arquivos OFX (PDF/CSV exigem layout conhecido).')
  }
}

/** Extrai "N/M" de parcelamento no fim da descrição: "- Parcela 1/6", "Parcela 5/6", "-02/10". */
function stripParcela(desc: string): { desc: string; parcelaNum: number | null; parcelaTotal: number | null } {
  const p =
    desc.match(/\s*-?\s*Parcela\s+(\d{1,2})\/(\d{1,2})\s*$/i) ?? desc.match(/\s*-\s*(\d{1,2})\/(\d{1,2})\s*$/)
  if (!p || p.index === undefined) return { desc: desc.trim(), parcelaNum: null, parcelaTotal: null }
  return { desc: desc.slice(0, p.index).trim(), parcelaNum: Number(p[1]), parcelaTotal: Number(p[2]) }
}

/**
 * Fatura de cartão em OFX (CCSTMTRS) — universal (qualquer emissor).
 * Convenção do app: despesa positiva, pagamento/crédito negativo. No OFX de cartão o
 * débito (compra) vem negativo e o crédito (pagamento) positivo → invertemos o sinal.
 */
function parseOfxCard(ofx: OfxStatement): ParsedStatement {
  const st = base(ofxBank(ofx) ?? 'outro')
  for (const t of ofx.transactions) {
    const credito = t.valor > 0 // entrada = pagamento/estorno
    const { desc, parcelaNum, parcelaTotal } = stripParcela(t.memo ?? t.name ?? '')
    const tipo: StatementTx['tipo'] = credito
      ? /pagamento/i.test(desc)
        ? 'pagamento'
        : 'estorno'
      : classify(desc)
    st.transactions.push({
      data: t.data,
      descricao: desc || (t.memo ?? ''),
      valor: -t.valor, // inverte: compra→positivo, pagamento→negativo
      parcelaNum,
      parcelaTotal,
      tipo,
      cartaoFinal: null,
    })
  }
  // OFX de cartão não traz vencimento nem limites — o total é a soma dos lançamentos (sem pagamentos)
  st.totalFatura = st.transactions.filter((t) => t.tipo !== 'pagamento').reduce((s, t) => s + t.valor, 0)
  st.warnings.push('OFX não traz vencimento nem limites — confirme o mês da fatura.')
  return st
}

// ---------- helpers ----------

function base(bank: BankId): ParsedStatement {
  return {
    bank,
    cardFinals: [],
    vencimento: null,
    mesRef: null,
    totalFatura: null,
    limiteTotal: null,
    limiteDisponivel: null,
    melhorDiaCompra: null,
    diaFechamento: null,
    transactions: [],
    warnings: [],
  }
}

function setMesRef(st: ParsedStatement): void {
  if (st.vencimento) st.mesRef = st.vencimento.slice(0, 7)
}

/** Primeiro valor monetário na linha que satisfaz `where` ou nas `lookahead` seguintes. */
function moneyNear(lines: string[], where: (l: string) => boolean, lookahead = 2): number | null {
  const idx = lines.findIndex(where)
  if (idx < 0) return null
  for (let i = idx; i <= Math.min(idx + lookahead, lines.length - 1); i++) {
    const m = lines[i].match(new RegExp(`R\\$ ?(${MONEY_RE.source})`))
    if (m) return brl(m[1])
  }
  return null
}

/** Ano de uma compra "DD/MM" relativo ao mês da fatura: meses maiores são do ano anterior. */
function inferYear(mm: number, mesRef: string | null): number {
  const refY = mesRef ? Number(mesRef.slice(0, 4)) : new Date().getFullYear()
  const refM = mesRef ? Number(mesRef.slice(5, 7)) : new Date().getMonth() + 1
  return mm > refM ? refY - 1 : refY
}

function classify(desc: string): StatementTx['tipo'] {
  const d = desc
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, '')
    .toUpperCase()
  // "PGTO BOLETO ..." (Inter) é boleto pago COM o cartão = despesa na fatura, não pagamento da fatura
  if (/PAGAMENTO|OBRIGADOPELOPAGAMENTO|PGTO(?!BOLETO)/.test(d) && !/PAGAMENTOS\*/.test(d)) return 'pagamento'
  if (/^ESTORNO|AJUSTECRED/.test(d)) return 'estorno'
  if (/JUROS|^IOF$|IOFDE|MULTA|MORA|ANUIDADE|TARIFA|ENCARGO|ROTATIVO/.test(d)) return 'encargo'
  return 'compra'
}

/** Palavras que indicam lançamento suspeito (taxas, seguros, encargos). */
export function isSuspicious(tx: StatementTx): boolean {
  if (tx.valor === 0) return false
  if (tx.tipo === 'encargo') return true
  return /seguro|iof\b|juros|multa|\bmora\b|anuidade|tarifa|rotativo|parcelamento de fatura|saque/i.test(tx.descricao)
}

/** Separa "DESC [NN/NN | NN DE NN] VALOR resto" pegando o primeiro token monetário. */
function splitDescValue(rest: string): { desc: string; valor: number; parcelaNum: number | null; parcelaTotal: number | null } | null {
  const m = rest.match(MONEY_RE)
  if (!m || m.index === undefined) return null
  const valor = brl(m[0])
  if (valor == null) return null
  let desc = rest.slice(0, m.index).trim().replace(/[-–]\s*$/, '').trim()
  let parcelaNum: number | null = null
  let parcelaTotal: number | null = null
  const p =
    desc.match(/(?:\(?Parcela\s+)(\d{1,2})\s+de\s+(\d{1,2})\)?\s*$/i) ??
    desc.match(/\b(\d{2})\s+DE\s+(\d{2})\b/) ??
    desc.match(/\s(\d{2})\/(\d{2})\s*$/)
  if (p) {
    parcelaNum = Number(p[1])
    parcelaTotal = Number(p[2])
    desc = (desc.slice(0, p.index) + ' ' + desc.slice(p.index! + p[0].length)).replace(/\s+/g, ' ').trim()
    desc = desc.replace(/\(\s*\)|\bParcela\b\s*$/gi, '').trim()
  }
  return { desc, valor, parcelaNum, parcelaTotal }
}

// ---------- Nubank CSV ----------

function csvFields(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let q = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (q) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"'
        i++
      } else if (c === '"') q = false
      else cur += c
    } else if (c === '"') q = true
    else if (c === ',') {
      out.push(cur)
      cur = ''
    } else cur += c
  }
  out.push(cur)
  return out
}

function parseNubankCsv(doc: ExtractedDoc): ParsedStatement {
  const st = base('nubank')
  for (const line of doc.pages[0].slice(1)) {
    const [date, title, amount] = csvFields(line)
    if (!date || !amount) continue
    const valor = brl(amount.trim())
    if (valor == null) continue
    let desc = title.trim()
    let parcelaNum: number | null = null
    let parcelaTotal: number | null = null
    const p = desc.match(/\s*-\s*Parcela\s+(\d{1,2})\/(\d{1,2})\s*$/i)
    if (p) {
      parcelaNum = Number(p[1])
      parcelaTotal = Number(p[2])
      desc = desc.slice(0, p.index).trim()
    }
    const tipo: StatementTx['tipo'] = /^pagamento/i.test(desc)
      ? 'pagamento'
      : /^estorno/i.test(desc)
        ? 'estorno'
        : classify(desc)
    st.transactions.push({
      data: date.trim(),
      descricao: desc,
      valor,
      parcelaNum,
      parcelaTotal,
      tipo,
      cartaoFinal: null,
    })
  }
  const compras = st.transactions.filter((t) => t.tipo !== 'pagamento')
  st.totalFatura = compras.reduce((s, t) => s + t.valor, 0)
  st.warnings.push('CSV não traz vencimento nem limites — selecione o mês da fatura.')
  return st
}

// ---------- Nubank PDF ----------

const MES_UP: Record<string, string> = {
  JAN: '01', FEV: '02', MAR: '03', ABR: '04', MAI: '05', JUN: '06',
  JUL: '07', AGO: '08', SET: '09', OUT: '10', NOV: '11', DEZ: '12',
}

function parseNubankPdf(doc: ExtractedDoc): ParsedStatement {
  const st = base('nubank')
  const full = doc.fullText
  const venc = full.match(/FATURA (\d{2}) (JAN|FEV|MAR|ABR|MAI|JUN|JUL|AGO|SET|OUT|NOV|DEZ) (\d{4})/)
  if (venc) st.vencimento = `${venc[3]}-${MES_UP[venc[2]]}-${venc[1]}`
  setMesRef(st)
  st.totalFatura = moneyNear(doc.pages.flat(), (l) => l.includes('Pagamento total da fatura'))
  const lim = full.match(new RegExp(`Limite total R\\$ ?(${MONEY_RE.source}) R\\$ ?(${MONEY_RE.source})`))
  if (lim) {
    const usado = brl(lim[1])!
    const disp = brl(lim[2])!
    st.limiteDisponivel = disp
    st.limiteTotal = usado + disp
  }

  let inTx = false
  for (const line of doc.pages.flat()) {
    if (/^TRANSAÇÕES DE /.test(line)) {
      inTx = true
      continue
    }
    if (!inTx) continue
    const m = line.match(/^(\d{2}) (JAN|FEV|MAR|ABR|MAI|JUN|JUL|AGO|SET|OUT|NOV|DEZ)\b(.*)$/)
    if (!m) continue
    let rest = m[3].trim()
    let cartaoFinal: string | null = null
    const cf = rest.match(/^•+ ?(\d{4})\s+/)
    if (cf) {
      cartaoFinal = cf[1]
      rest = rest.slice(cf[0].length)
      if (cartaoFinal && !st.cardFinals.includes(cartaoFinal)) st.cardFinals.push(cartaoFinal)
    }
    // valores: "R$ 12,34" | "−R$ 12,34" (U+2212) | "-R$ 1.234,56"
    const vm = rest.match(new RegExp(`([−-]?)R\\$ ?(${MONEY_RE.source})\\s*$`))
    if (!vm) continue
    let valor = brl(vm[2])
    if (valor == null) continue
    if (vm[1] === '−' || vm[1] === '-') valor = -valor
    let desc = rest.slice(0, vm.index).trim()
    let parcelaNum: number | null = null
    let parcelaTotal: number | null = null
    const p = desc.match(/\s*-\s*Parcela\s+(\d{1,2})\/(\d{1,2})\s*$/i)
    if (p) {
      parcelaNum = Number(p[1])
      parcelaTotal = Number(p[2])
      desc = desc.slice(0, p.index).trim()
    }
    if (/^Saldo restante/i.test(desc) && valor === 0) continue
    const mm = Number(MES_UP[m[2]])
    const data = `${inferYear(mm, st.mesRef)}-${MES_UP[m[2]]}-${m[1]}`
    st.transactions.push({
      data,
      descricao: desc,
      valor,
      parcelaNum,
      parcelaTotal,
      tipo: /^pagamento/i.test(desc) ? 'pagamento' : /^estorno/i.test(desc) ? 'estorno' : classify(desc),
      cartaoFinal,
    })
  }
  return st
}

// ---------- Caixa ----------

function parseCaixa(doc: ExtractedDoc): ParsedStatement {
  const st = base('caixa')
  const lines = doc.pages.flat()
  const full = doc.fullText

  const vIdx = lines.findIndex((l) => l.trim() === 'VENCIMENTO')
  if (vIdx >= 0) {
    for (let i = vIdx + 1; i < Math.min(vIdx + 4, lines.length); i++) {
      const d = brDate(lines[i])
      if (d) {
        st.vencimento = d
        break
      }
    }
  }
  setMesRef(st)
  const tIdx = lines.findIndex((l) => l.includes('VALOR TOTAL DESTA FATURA'))
  if (tIdx >= 0) {
    for (let i = tIdx; i < Math.min(tIdx + 4, lines.length); i++) {
      const m = lines[i].match(new RegExp(`R\\$ ?(${MONEY_RE.source})`))
      if (m) {
        st.totalFatura = brl(m[1])
        break
      }
    }
  }
  const lt = full.match(new RegExp(`^TOTAL R\\$ ?(${MONEY_RE.source})`, 'm'))
  if (lt) st.limiteTotal = brl(lt[1])
  const ld = full.match(new RegExp(`DISPONIVEL R\\$ ?(${MONEY_RE.source})`))
  if (ld) st.limiteDisponivel = brl(ld[1])
  const melhor = full.match(/Melhor data para compra: (\d{2})\/(\d{2})\/(\d{4})/)
  if (melhor) {
    st.melhorDiaCompra = Number(melhor[1])
    // fechamento é o dia anterior ao melhor dia de compra
    st.diaFechamento = ((Number(melhor[1]) + 26) % 28) + 1
  }

  for (const m of full.matchAll(/\(Cartão (\d{4})\)/g)) {
    if (!st.cardFinals.includes(m[1])) st.cardFinals.push(m[1])
  }

  let cartaoFinal: string | null = null
  for (const line of lines) {
    const sec = line.match(/\(Cartão (\d{4})\)/)
    if (sec) cartaoFinal = sec[1]
    // a coluna esquerda (tabela de juros/pontos) é mesclada na mesma linha — a transação
    // pode começar no meio: procura "DD/MM ... 1.234,56D|C" em qualquer posição
    let m: RegExpMatchArray | null = null
    for (const dm of line.matchAll(/(\d{2})\/(\d{2}) /g)) {
      const rest = line.slice(dm.index! + dm[0].length)
      if (new RegExp(`(${MONEY_RE.source})[DC]\\b`).test(rest)) {
        m = [dm[0], dm[1], dm[2], rest] as unknown as RegExpMatchArray
        break
      }
    }
    if (!m) continue
    const rest = m[3]
    // valor com sufixo D (débito) ou C (crédito)
    const vm = rest.match(new RegExp(`(${MONEY_RE.source})([DC])\\b`))
    if (!vm || vm.index === undefined) continue
    let valor = brl(vm[1])
    if (valor == null) continue
    if (vm[2] === 'C') valor = -valor
    let desc = rest.slice(0, vm.index).trim()
    if (/TOTAL DA FATURA ANTERIOR/i.test(desc)) continue
    let parcelaNum: number | null = null
    let parcelaTotal: number | null = null
    const p = desc.match(/\b(\d{2}) DE (\d{2})\b/)
    if (p && p.index !== undefined) {
      parcelaNum = Number(p[1])
      parcelaTotal = Number(p[2])
      desc = (desc.slice(0, p.index) + desc.slice(p.index + p[0].length)).replace(/\s+/g, ' ').trim()
    }
    const mm = Number(m[2])
    st.transactions.push({
      data: `${inferYear(mm, st.mesRef)}-${m[2]}-${m[1]}`,
      descricao: desc,
      valor,
      parcelaNum,
      parcelaTotal,
      tipo: valor < 0 ? (/PAGAMENTO/i.test(desc) ? 'pagamento' : 'estorno') : classify(desc),
      cartaoFinal,
    })
  }
  return st
}

// ---------- Inter ----------

function parseInter(doc: ExtractedDoc): ParsedStatement {
  const st = base('inter')
  const lines = doc.pages.flat()
  const full = doc.fullText

  // rodapé repete: "0000****0000 01/01/2099 R$ 1.234,56" (número do cartão, vencimento e total)
  const foot = full.replace(/ /g, '').match(new RegExp(`\\d{4}\\*{4}\\d{4}(\\d{2}/\\d{2}/\\d{4})R\\$?(${MONEY_RE.source})`))
  if (foot) {
    st.vencimento = brDate(foot[1])
    st.totalFatura = brl(foot[2])
  }
  if (!st.vencimento) {
    const vi = lines.findIndex((l) => l.includes('Data de Vencimento'))
    if (vi >= 0) {
      for (let i = vi; i < Math.min(vi + 3, lines.length); i++) {
        const d = brDate(lines[i])
        if (d) {
          st.vencimento = d
          break
        }
      }
    }
  }
  setMesRef(st)
  st.limiteTotal = moneyNear(lines, (l) => l.includes('Limite de crédito total'), 3)
  // primeiro rótulo duplo "Utilizado: Disponível:" é o global; o par de valores vem 1–3 linhas depois
  const labelIdx = lines.findIndex((l) => l.includes('Utilizado:') && l.includes('Disponível:'))
  if (labelIdx >= 0) {
    for (let i = labelIdx + 1; i <= Math.min(labelIdx + 3, lines.length - 1); i++) {
      const pair = lines[i].match(new RegExp(`R\\$ ?(${MONEY_RE.source})\\s+R\\$ ?(${MONEY_RE.source})`))
      if (pair) {
        st.limiteDisponivel = brl(pair[2])
        break
      }
    }
  }
  const corte = full.match(/Data de corte:\s*(\d{2})\/(\d{2})\/(\d{4})/)
  if (corte) {
    st.diaFechamento = Number(corte[1])
    st.melhorDiaCompra = (Number(corte[1]) % 28) + 1
  }

  for (const m of full.replace(/ /g, '').matchAll(/\d{4}\*{4}(\d{4})/g)) {
    if (!st.cardFinals.includes(m[1])) st.cardFinals.push(m[1])
  }

  let cartaoFinal: string | null = null
  for (const line of lines) {
    const stripped = line.replace(/\s/g, '')
    const sec = stripped.match(/^CARTÃO\d{4}\*{4}(\d{4})$/)
    if (sec) {
      cartaoFinal = sec[1]
      continue
    }
    const m = line.match(/^(\d{2}) de (\w{3})\.? (?:de )?(\d{4})\s+(.+)$/)
    if (!m) continue
    const mm = MES_ABREV[m[2].toLowerCase()]
    if (!mm) continue
    const rest = m[4]
    const vm = rest.match(new RegExp(`(\\+ ?)?R\\$ ?(${MONEY_RE.source})\\s*$`))
    if (!vm || vm.index === undefined) continue
    let valor = brl(vm[2])
    if (valor == null) continue
    const credito = !!vm[1]
    if (credito) valor = -valor
    let desc = rest.slice(0, vm.index).trim().replace(/[-–]\s*$/, '').trim()
    let parcelaNum: number | null = null
    let parcelaTotal: number | null = null
    const p = desc.match(/\(Parcela\s+(\d{1,2}) de (\d{1,2})\)/i)
    if (p && p.index !== undefined) {
      parcelaNum = Number(p[1])
      parcelaTotal = Number(p[2])
      desc = (desc.slice(0, p.index) + desc.slice(p.index + p[0].length)).replace(/\s+/g, ' ').trim()
    }
    // créditos "+ R$" (estorno de compra, VL FAT EF/PG ENT PR EF do parcelamento de fatura,
    // pagamento online) NÃO abatem o total desta fatura no Inter — o banco fecha a fatura como
    // Σ débitos − valor antecipado. Tratamos como 'pagamento' (fora da soma, não importados).
    const tipo = credito ? 'pagamento' : classify(desc)
    st.transactions.push({
      data: `${m[3]}-${mm}-${m[1]}`,
      descricao: desc.replace(/\s+/g, ' '),
      valor: tipo === 'pagamento' && valor > 0 ? -valor : valor,
      parcelaNum,
      parcelaTotal,
      tipo,
      cartaoFinal,
    })
  }

  // resumo: "Valor antecipado R$ 12,34" — crédito que o banco desconta do total da fatura;
  // entra como estorno para a soma das linhas bater com "Fatura atual"
  const antecipado = full.match(new RegExp(`Valor antecipado\\s+R\\$ ?(${MONEY_RE.source})`))
  const antecipadoValor = antecipado ? brl(antecipado[1]) : null
  if (antecipadoValor != null && antecipadoValor > 0) {
    st.transactions.push({
      data: null,
      descricao: 'Valor antecipado (desconto da fatura)',
      valor: -antecipadoValor,
      parcelaNum: null,
      parcelaTotal: null,
      tipo: 'estorno',
      cartaoFinal: null,
    })
  }
  return st
}

// ---------- Mercado Pago ----------

function parseMercadoPago(doc: ExtractedDoc): ParsedStatement {
  const st = base('mercadopago')
  const lines = doc.pages.flat()
  const full = doc.fullText

  const venc = full.match(/Vencimento: (\d{2}\/\d{2}\/\d{4})/) ?? full.match(/Vence em\b[\s\S]{0,80}?(\d{2}\/\d{2}\/\d{4})/)
  if (venc) st.vencimento = brDate(venc[1])
  setMesRef(st)
  const total = full.match(new RegExp(`^Total R\\$ ?(${MONEY_RE.source})`, 'm'))
  if (total) st.totalFatura = brl(total[1])
  // topo: "Total a pagar Vence em Limite total Saque total" / "01/01/2099 R$ 10.000,00 R$ 0,00"
  const head = lines.findIndex((l) => l.includes('Limite total'))
  if (head >= 0) {
    for (let i = head + 1; i < Math.min(head + 3, lines.length); i++) {
      const ms = [...lines[i].matchAll(new RegExp(`R\\$ ?(${MONEY_RE.source})`, 'g'))]
      if (ms.length >= 1 && lines[i].includes('/')) {
        st.limiteTotal = brl(ms[0][1])
        break
      }
    }
  }
  for (const m of full.matchAll(/\[\*+(\d{4})\]/g)) {
    if (!st.cardFinals.includes(m[1])) st.cardFinals.push(m[1])
  }

  let inTx = false
  let cartaoFinal: string | null = null
  for (const line of lines) {
    if (/Movimentações na fatura|Detalhes de consumo/i.test(line)) {
      inTx = true
      continue
    }
    if (!inTx) continue
    const sec = line.match(/\[\*+(\d{4})\]/)
    if (sec) {
      cartaoFinal = sec[1]
      continue
    }
    const m = line.match(/^(\d{2})\/(\d{2}) (.+)$/)
    if (!m) continue
    const rest = m[3]
    const vm = rest.match(new RegExp(`(-? ?)R\\$ ?(${MONEY_RE.source})\\s*$`))
    if (!vm || vm.index === undefined) continue
    let valor = brl(vm[2])
    if (valor == null) continue
    if (vm[1].trim() === '-') valor = -valor
    let desc = rest.slice(0, vm.index).trim()
    let parcelaNum: number | null = null
    let parcelaTotal: number | null = null
    const p = desc.match(/Parcela\s+(\d{1,2}) de (\d{1,2})\s*$/i)
    if (p && p.index !== undefined) {
      parcelaNum = Number(p[1])
      parcelaTotal = Number(p[2])
      desc = desc.slice(0, p.index).trim()
    }
    const tipo = /^Pagamento da fatura/i.test(desc) ? 'pagamento' : classify(desc)
    const mm = Number(m[2])
    st.transactions.push({
      data: `${inferYear(mm, st.mesRef)}-${m[2]}-${m[1]}`,
      descricao: desc,
      valor: tipo === 'pagamento' ? -Math.abs(valor) : valor,
      parcelaNum,
      parcelaTotal,
      tipo,
      cartaoFinal,
    })
  }
  return st
}

// ---------- Itaú ----------

function parseItau(doc: ExtractedDoc): ParsedStatement {
  const st = base('itau')
  const lines = doc.pages.flat()
  const full = doc.fullText

  const venc = full.match(/(?:Data de )?Vencimento\s*\n?\s*(\d{2}\/\d{2}\/\d{4})/i) ?? full.match(/(\d{2}\/\d{2}\/\d{4})/)
  if (venc) st.vencimento = brDate(venc[1])
  setMesRef(st)
  const total = full.match(new RegExp(`Lançamentos no cartão\\s+(${MONEY_RE.source})`))
  if (total) st.totalFatura = brl(total[1])
  else {
    const doc2 = full.match(new RegExp(`Valor do Documento[\\s\\S]{0,60}?R\\$ ?(${MONEY_RE.source})`))
    if (doc2) st.totalFatura = brl(doc2[1])
  }
  const fech = full.match(/próximo fechamento:\s*(\d{2})\/(\d{2})\/(\d{4})/)
  if (fech) {
    st.diaFechamento = Number(fech[1])
    st.melhorDiaCompra = (Number(fech[1]) % 28) + 1
  }
  const lim = full.match(new RegExp(`Limite de crédito\\s+(${MONEY_RE.source})`))
  if (lim) st.limiteTotal = brl(lim[1])

  let inTx = false
  for (const line of lines) {
    if (/Lançamentos: compras e saques|Pagamentos efetuados/.test(line)) {
      inTx = true
      continue
    }
    // a seção seguinte lista parcelas das PRÓXIMAS faturas — não pertencem a esta
    if (/Compras parceladas - próximas faturas/.test(line)) {
      inTx = false
      continue
    }
    if (!inTx) continue
    const m = line.match(/^(\d{2})\/(\d{2}) (.+)$/)
    if (!m) continue
    const sv = splitDescValue(m[3])
    if (!sv) continue
    if (/^Total dos pagamentos/i.test(sv.desc)) continue
    const tipo = /PAGAMENTO/i.test(sv.desc) ? 'pagamento' : classify(sv.desc)
    const mm = Number(m[2])
    st.transactions.push({
      data: `${inferYear(mm, st.mesRef)}-${m[2]}-${m[1]}`,
      descricao: sv.desc,
      valor: tipo === 'pagamento' ? -Math.abs(sv.valor) : sv.valor,
      parcelaNum: sv.parcelaNum,
      parcelaTotal: sv.parcelaTotal,
      tipo,
      cartaoFinal: null,
    })
  }
  return st
}
