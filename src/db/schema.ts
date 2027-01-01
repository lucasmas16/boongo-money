/**
 * Schema BoongoMoney (PLANO.md §3).
 * Convenções:
 * - Valores monetários em CENTAVOS (integer) — nunca float, evita erro de arredondamento.
 * - Datas em texto ISO (YYYY-MM-DD ou ISO completo); mês de referência como 'YYYY-MM'.
 * - PKs em texto (UUID) para facilitar merge/sincronização futura entre dispositivos.
 */
import { sql } from 'drizzle-orm'
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

export const profile = sqliteTable('profile', {
  id: text('id').primaryKey(),
  nome: text('nome').notNull(),
  moeda: text('moeda').notNull().default('BRL'),
  prefs: text('prefs', { mode: 'json' }),
  createdAt: text('created_at').notNull(),
})

export const cards = sqliteTable('cards', {
  id: text('id').primaryKey(),
  nome: text('nome').notNull(),
  /** banco emissor — restrito aos bancos cuja fatura sabemos ler (BankId) */
  emissor: text('emissor'),
  bandeira: text('bandeira'),
  final: text('final'),
  limiteTotal: integer('limite_total'),
  limiteDisponivel: integer('limite_disponivel'),
  diaVencimento: integer('dia_vencimento'),
  melhorDiaCompra: integer('melhor_dia_compra'),
  diaFechamento: integer('dia_fechamento'),
  /** mês ('YYYY-MM') da fatura que atualizou limite/datas — só faturas iguais ou mais novas sobrescrevem */
  dadosFaturaMes: text('dados_fatura_mes'),
  cor: text('cor'),
  arquivado: integer('arquivado', { mode: 'boolean' }).notNull().default(false),
})

export const invoices = sqliteTable(
  'invoices',
  {
    id: text('id').primaryKey(),
    cardId: text('card_id')
      .notNull()
      .references(() => cards.id),
    mesRef: text('mes_ref').notNull(),
    status: text('status', { enum: ['aberta', 'fechada', 'paga'] })
      .notNull()
      .default('aberta'),
    totalFatura: integer('total_fatura'),
    vencimento: text('vencimento'),
    pagoEm: text('pago_em'),
    valorPago: integer('valor_pago'),
  },
  (t) => [index('idx_invoices_card_mes').on(t.cardId, t.mesRef)],
)

export const cardExpenses = sqliteTable(
  'card_expenses',
  {
    id: text('id').primaryKey(),
    cardId: text('card_id')
      .notNull()
      .references(() => cards.id),
    invoiceMes: text('invoice_mes').notNull(),
    estabelecimento: text('estabelecimento').notNull(),
    descricao: text('descricao'),
    dataCompra: text('data_compra'),
    valorParcela: integer('valor_parcela').notNull(),
    parcelaNum: integer('parcela_num'),
    parcelaTotal: integer('parcela_total'),
    valorTotalCompra: integer('valor_total_compra'),
    grupoParcelamentoId: text('grupo_parcelamento_id'),
    recorrente: integer('recorrente', { mode: 'boolean' }).notNull().default(false),
    categoriaId: text('categoria_id').references(() => categories.id),
    origem: text('origem', { enum: ['manual', 'import', 'whatsapp'] })
      .notNull()
      .default('manual'),
    statusConciliacao: text('status_conciliacao', {
      enum: ['pendente', 'conciliado', 'divergente', 'so_fatura', 'so_manual'],
    })
      .notNull()
      .default('pendente'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    index('idx_card_expenses_card_mes').on(t.cardId, t.invoiceMes),
    index('idx_card_expenses_grupo').on(t.grupoParcelamentoId),
  ],
)

export const accounts = sqliteTable('accounts', {
  id: text('id').primaryKey(),
  banco: text('banco').notNull(),
  apelido: text('apelido'),
  saldo: integer('saldo').notNull().default(0),
  limiteChequeEspecial: integer('limite_cheque_especial'),
  tipo: text('tipo'),
  /** data (ISO) do saldo mais recente conhecido — extrato antigo não sobrescreve saldo mais novo */
  saldoData: text('saldo_data'),
})

/** Transações de extrato bancário importadas (livro-razão da conta). Sinal: + entrada, − saída. */
export const accountTransactions = sqliteTable(
  'account_transactions',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    mesRef: text('mes_ref').notNull(),
    data: text('data'),
    descricao: text('descricao').notNull(),
    valor: integer('valor').notNull(),
    tipo: text('tipo'),
    /** identificador único do banco (OFX FITID) quando disponível */
    fitid: text('fitid'),
    /** chave de deduplicação por conta: FITID, ou hash(data|valor|descrição) */
    dedupKey: text('dedup_key').notNull(),
    /** saldo após o lançamento, quando o extrato informa (ex.: CSV do Inter) */
    saldoApos: integer('saldo_apos'),
    suspeito: integer('suspeito', { mode: 'boolean' }).notNull().default(false),
    origem: text('origem').notNull().default('import'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    index('idx_acct_tx_acct_mes').on(t.accountId, t.mesRef),
    uniqueIndex('idx_acct_tx_dedup').on(t.accountId, t.dedupKey),
  ],
)

/** Status do extrato por conta e mês: se cobre o mês todo (completo) ou ainda é parcial (pendente). */
export const accountStatements = sqliteTable(
  'account_statements',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    mesRef: text('mes_ref').notNull(),
    dtStart: text('dt_start'),
    dtEnd: text('dt_end'),
    /** 1 = o extrato cobre até o fim do mês; 0 = parcial (mês em aberto / pendente) */
    completo: integer('completo', { mode: 'boolean' }).notNull().default(false),
    saldo: integer('saldo'),
    saldoData: text('saldo_data'),
    atualizadoEm: text('atualizado_em'),
  },
  (t) => [uniqueIndex('idx_acct_stmt').on(t.accountId, t.mesRef)],
)

export const provisionedExpenses = sqliteTable('provisioned_expenses', {
  id: text('id').primaryKey(),
  accountId: text('account_id').references(() => accounts.id),
  descricao: text('descricao').notNull(),
  valorPrevisto: integer('valor_previsto').notNull(),
  diaVencimento: integer('dia_vencimento'),
  recorrencia: text('recorrencia', { enum: ['mensal', 'anual', 'unica'] })
    .notNull()
    .default('mensal'),
  valorVariavel: integer('valor_variavel', { mode: 'boolean' }).notNull().default(false),
  requerConfirmacao: integer('requer_confirmacao', { mode: 'boolean' }).notNull().default(false),
  categoriaId: text('categoria_id').references(() => categories.id),
  ativo: integer('ativo', { mode: 'boolean' }).notNull().default(true),
  /** vigência: gera ocorrências de mes_inicio até mes_fim (ambos 'YYYY-MM'; null = sem limite) */
  mesInicio: text('mes_inicio'),
  mesFim: text('mes_fim'),
  /** ISO de quando foi encerrada (ativo=0) — ordena a lista das últimas desativadas */
  desativadaEm: text('desativada_em'),
})

export const expenseInstances = sqliteTable(
  'expense_instances',
  {
    id: text('id').primaryKey(),
    provisionedId: text('provisioned_id').references(() => provisionedExpenses.id),
    mesRef: text('mes_ref').notNull(),
    descricao: text('descricao').notNull(),
    valorPrevisto: integer('valor_previsto'),
    valorConfirmado: integer('valor_confirmado'),
    vencimento: text('vencimento'),
    status: text('status', { enum: ['previsto', 'confirmado', 'pago'] })
      .notNull()
      .default('previsto'),
  },
  (t) => [index('idx_expense_instances_mes').on(t.mesRef)],
)

/** Template de receita recorrente — materializa uma ocorrência por mês dentro da vigência. */
export const provisionedIncomes = sqliteTable('provisioned_incomes', {
  id: text('id').primaryKey(),
  descricao: text('descricao').notNull(),
  valorPrevisto: integer('valor_previsto').notNull(),
  valorVariavel: integer('valor_variavel', { mode: 'boolean' }).notNull().default(false),
  ativo: integer('ativo', { mode: 'boolean' }).notNull().default(true),
  mesInicio: text('mes_inicio'),
  mesFim: text('mes_fim'),
})

export const incomes = sqliteTable(
  'incomes',
  {
    id: text('id').primaryKey(),
    descricao: text('descricao').notNull(),
    mesRef: text('mes_ref').notNull(),
    valorPrevisto: integer('valor_previsto'),
    valorEfetivo: integer('valor_efetivo'),
    confirmadoEm: text('confirmado_em'),
    recorrente: integer('recorrente', { mode: 'boolean' }).notNull().default(false),
    valorVariavel: integer('valor_variavel', { mode: 'boolean' }).notNull().default(false),
    /** vínculo com o template recorrente (null = receita avulsa de um mês) */
    provisionedIncomeId: text('provisioned_income_id').references(() => provisionedIncomes.id),
  },
  (t) => [index('idx_incomes_mes').on(t.mesRef), index('idx_incomes_provisioned').on(t.provisionedIncomeId)],
)

export const investments = sqliteTable('investments', {
  id: text('id').primaryKey(),
  instituicao: text('instituicao').notNull(),
  tipo: text('tipo', { enum: ['renda_fixa', 'renda_variavel', 'fundos', 'cripto', 'outro'] }).notNull(),
  indexador: text('indexador'),
  valorAportado: integer('valor_aportado').notNull().default(0),
  valorAtual: integer('valor_atual'),
  dataAporte: text('data_aporte'),
  dataPrevistaResgate: text('data_prevista_resgate'),
  liquidez: text('liquidez'),
  observacao: text('observacao'),
})

export const goals = sqliteTable('goals', {
  id: text('id').primaryKey(),
  descricao: text('descricao').notNull(),
  valorAlvo: integer('valor_alvo').notNull(),
  dataAlvo: text('data_alvo'),
  status: text('status', { enum: ['ativa', 'concluida', 'cancelada'] })
    .notNull()
    .default('ativa'),
})

export const goalInvestments = sqliteTable(
  'goal_investments',
  {
    goalId: text('goal_id')
      .notNull()
      .references(() => goals.id),
    investmentId: text('investment_id')
      .notNull()
      .references(() => investments.id),
    /** % do investimento alocada nesta meta (0–100) — evita contar o mesmo valor em duas metas */
    percentual: integer('percentual').notNull().default(100),
  },
  (t) => [primaryKey({ columns: [t.goalId, t.investmentId] })],
)

export const categories = sqliteTable('categories', {
  id: text('id').primaryKey(),
  nome: text('nome').notNull(),
  icone: text('icone'),
  orcamentoMensal: integer('orcamento_mensal'),
})

export const merchantRules = sqliteTable('merchant_rules', {
  id: text('id').primaryKey(),
  padrao: text('padrao').notNull(),
  categoriaId: text('categoria_id')
    .notNull()
    .references(() => categories.id),
})

export const importBatches = sqliteTable(
  'import_batches',
  {
    id: text('id').primaryKey(),
    /** hash do arquivo — a dedup é por arquivo + destino (cartão/conta), não global */
    fileHash: text('file_hash').notNull(),
    banco: text('banco'),
    cardId: text('card_id').references(() => cards.id),
    accountId: text('account_id').references(() => accounts.id),
    importedAt: text('imported_at').notNull(),
    resultado: text('resultado', { mode: 'json' }),
  },
  (t) => [
    uniqueIndex('idx_import_batches_card_hash').on(t.fileHash, t.cardId).where(sql`${t.cardId} IS NOT NULL`),
    uniqueIndex('idx_import_batches_account_hash').on(t.fileHash, t.accountId).where(sql`${t.accountId} IS NOT NULL`),
    uniqueIndex('idx_import_batches_unscoped_hash')
      .on(t.fileHash)
      .where(sql`${t.cardId} IS NULL AND ${t.accountId} IS NULL`),
  ],
)

export const alerts = sqliteTable('alerts', {
  id: text('id').primaryKey(),
  tipo: text('tipo').notNull(),
  referencia: text('referencia'),
  mensagem: text('mensagem').notNull(),
  dueAt: text('due_at'),
  status: text('status', { enum: ['pendente', 'resolvido', 'ignorado'] })
    .notNull()
    .default('pendente'),
  payload: text('payload', { mode: 'json' }),
})

/** Journal de mutações — base do versionamento e da futura sincronização entre dispositivos. */
export const auditLog = sqliteTable('audit_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ts: text('ts').notNull(),
  entidade: text('entidade').notNull(),
  entidadeId: text('entidade_id'),
  acao: text('acao', { enum: ['insert', 'update', 'delete'] }).notNull(),
  payload: text('payload', { mode: 'json' }),
})

/** Metadados do cofre (device_id, backup_seq, etc.). */
export const appMeta = sqliteTable('app_meta', {
  key: text('key').primaryKey(),
  value: text('value'),
})
