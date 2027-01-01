import { createHash } from 'node:crypto'

// Faturas, extratos e planilha inventados, no formato de cada banco. Usados pela referência e pelo teste de telas.
// Nenhum nome, número ou valor é real.
export const DOCUMENTOS = {
  'nubank.csv': `date,title,amount
2026-12-02,Padaria Exemplo,"18,40"
2026-12-03,"Loja Fictícia, Centro - Parcela 2/5","120,00"
2026-12-04,Pagamento recebido,"-500,00"
2026-12-05,Estorno de Loja Modelo,"-30,00"
2026-12-06,Juros de atraso,"4,10"`,
  'nubank.pdf': `Olá, Pessoa Exemplo. FATURA 08 JAN 2027
Esta é a sua fatura de janeiro
Pagamento total da fatura R$ 1.348,90
Limite total R$ 1.348,90 R$ 6.651,10
TRANSAÇÕES DE 01 DEZ A 01 JAN
01 DEZ Pagamento em 01 DEZ −R$ 900,00
03 DEZ •••• 4321 Mercado Exemplo R$ 187,40
05 DEZ •••• 4321 Notebook Fictício - Parcela 3/10 R$ 419,90
12 DEZ •••• 4321 Viagem Inventada - Parcela 1/4 R$ 731,60
20 DEZ •••• 4321 Estorno de Cinema Modelo −R$ 40,00
28 DEZ Saldo restante da fatura anterior R$ 0,00
02 JAN •••• 4321 Farmácia Modelo R$ 50,00`,
  'caixa.pdf': `CARTÕES CAIXA
VENCIMENTO
10/01/2027
VALOR TOTAL DESTA FATURA
R$ 265,30
TOTAL R$ 3.000,00
DISPONIVEL R$ 2.734,70
Melhor data para compra: 02/01/2027
COMPRAS (Cartão 1111)
05/12 TOTAL DA FATURA ANTERIOR 300,00D
06/12 PAGAMENTO EFETUADO 300,00C
Taxa de juros 08/12 SUPERMERCADO EXEMPLO CIDADE 145,30D
10/12 LOJA INVENTADA 03 DE 12 CIDADE 90,00D
COMPRAS (Cartão 2222)
22/12 ESTORNO LOJA MODELO 20,00C
23/12 ANUIDADE 50,00D`,
  'inter.pdf': `Banco Inter
Data de Vencimento
05/01/2027
Limite de crédito total
R$ 4.000,00
Utilizado: Disponível:
R$ 480,00 R$ 3.520,00
Data de corte: 26/12/2026
CARTÃO 1234****9876
03 de dez. 2026 PGTO BOLETO EXEMPLO - R$ 200,00
09 de dez. 2026 MOVEIS FICTICIOS (Parcela 02 de 06) - R$ 310,00
11 de dez. 2026 PAGAMENTO ON LINE - + R$ 350,00
15 de dez. 2026 CAFE INVENTADO - R$ 20,00
Valor antecipado R$ 50,00
1234****9876 05/01/2027 R$ 480,00`,
  'mercadopago.pdf': `Mercado Pago
Total a pagar Vence em Limite total Saque total
15/01/2027 R$ 2.500,00 R$ 0,00
Vencimento: 15/01/2027
Total R$ 325,50
Movimentações na fatura
12/12 Pagamento da fatura de dezembro R$ 180,00
Cartão Visa [************5678]
14/12 LOJA EXEMPLO Parcela 2 de 3 R$ 300,00
02/01 LIVRARIA MODELO R$ 25,50`,
  'itau.pdf': `Banco Itaú
Data de Vencimento
07/01/2027
Previsão do próximo fechamento: 27/01/2027
Limite de crédito 5.000,00
Lançamentos no cartão 612,00
Pagamentos efetuados
05/12 PAGAMENTO DEB AUTOMATICO - 410,00
Total dos pagamentos - 410,00
Lançamentos: compras e saques
08/12 RESTAURANTE EXEMPLO 112,00
16/12 GELADEIRA MODELO 04/10 500,00
Compras parceladas - próximas faturas
16/12 GELADEIRA MODELO 05/10 500,00`,
  // Outros desenhos que os mesmos bancos usam.
  'inter-creditos.pdf': `Banco Inter
1234****9999 07/07/2026 R$ 300,00
CARTÃO 1234****9999
Data Movimentação Beneficiário Valor
10 de jun. 2026 PGTO BOLETO A VISTA LUZ - R$ 200,00
10 de jun. 2026 JUROS PGTO BOLETO - R$ 30,00
11 de jun. 2026 MERCADO EXEMPLO - R$ 120,00
12 de jun. 2026 CRED COMPRA NACIONAL - + R$ 50,00
12 de jun. 2026 VL FAT EF - + R$ 500,00
Valor antecipado R$ 50,00
Total CARTÃO 1234****9999 R$ 350,00`,
  'mercadopago-consumo.pdf': `Mercado Pago
Vencimento: 20/10/2026
Total R$ 125,50
Detalhes de consumo
Cartão Visa [************1234]
Data Movimentações Valor em R$
12/09 LOJA EXEMPLO Parcela 2 de 27 R$ 100,00
20/09 MERCADO EXEMPLO R$ 25,50
Total R$ 125,50
Detalhes de consumo
Cartão Visa [************5678]
21/09 Pagamento da fatura - R$ 80,00`,
  'itau-parcelas.pdf': `Itaú Unibanco
Vencimento 07/01/2027
Valor do Documento
R$ 300,00
Lançamentos: compras e saques
08/12 LOJA EXEMPLO 03 DE 12 CIDADE 90,00
09/12 MOVEIS MODELO (Parcela 2 de 6) 150,00
10/12 CURSO FICTICIO Parcela 4 de 8 60,00`,
  'cartao.ofx': `OFXHEADER:100
DATA:OFXSGML
<OFX><SIGNONMSGSRSV1><SONRS><FI><ORG>NU PAGAMENTOS S.A.</ORG><FID>260</FID></FI></SONRS></SIGNONMSGSRSV1>
<CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CURDEF>BRL
<CCACCTFROM><ACCTID>exemplo</CCACCTFROM>
<BANKTRANLIST><DTSTART>20261201<DTEND>20261231
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261207120000.000[-3:BRT]<TRNAMT>-100.00<FITID>a1<MEMO>Loja Exemplo - Parcela 1/3</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261209<TRNAMT>-42.50<FITID>a2<NAME>Padaria Modelo</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261210<TRNAMT>50.00<FITID>a3<MEMO>Pagamento recebido</STMTTRN>
</BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>`,
  'conta.ofx': `OFXHEADER:100
<OFX><SIGNONMSGSRSV1><SONRS><FI><ORG>Banco Intermedium S/A</ORG><FID>077</FID></FI></SONRS></SIGNONMSGSRSV1>
<BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>BRL
<BANKACCTFROM><BANKID>077<ACCTID>exemplo<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20261115<DTEND>20261220
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261205<TRNAMT>1200.00<FITID>b1<MEMO>Salário Fictício</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261206<TRNAMT>-12.00<FITID>b2<MEMO>Seguro cartão protegido</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261128<TRNAMT>-80,50<FITID>b3<MEMO>Mercado Exemplo</STMTTRN>
</BANKTRANLIST><LEDGERBAL><BALAMT>1188.00<DTASOF>20261220</LEDGERBAL></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`,
  'conta-nubank.csv': `Data,Valor,Identificador,Descrição
01/12/2026,-45.90,id-1,Compra no débito - Mercado Exemplo
02/12/2026,300.00,id-2,"Transferência recebida, Pessoa Exemplo"
03/12/2026,-7.50,id-3,Tarifa inventada`,
  'conta-inter.csv': ` Extrato Conta Corrente
Conta ;exemplo
Período ;01/12/2026 a 31/12/2026
Saldo ;2.150,75

Data Lançamento;Histórico;Descrição;Valor;Saldo
05/12/2026;Pix recebido;Pessoa Exemplo;500,00;2.500,00
09/12/2026;Pagamento efetuado;Conta de Luz Exemplo;-349,25;2.150,75`,
  'conta.pdf': `Extrato da conta exemplo
01/12/2026 PIX RECEBIDO PESSOA EXEMPLO 250,00 1.250,00
04/12/2026 COMPRA DEBITO PADARIA EXEMPLO -30,00 1.220,00
Saldo final 1.220,00`,
}

/** Banco que nem o app atual conhece: serve ao leitor geral. */
export const DESCONHECIDA = `BANCO MODELO S.A. Fatura do cartão Platinum
Cliente PESSOA EXEMPLO Cartão 5555 **** **** 7788
Valor total desta fatura R$ 1.012,35 Vencimento 12/01/2027 Limite total R$ 9.500,00
Pagamento obrigatório R$ 151,85 Juros do rotativo 14,9% a.m. CET 480,1% a.a.
Resumo Fatura anterior R$ 640,00 Pagamentos -R$ 640,00
Lançamentos nacionais
Data Estabelecimento Parcela Valor (R$)
10/12 PAGAMENTO RECEBIDO - OBRIGADO -640,00
11/12 SUPERMERCADO FICTICIO 312,45
13/12 LOJA DE MOVEIS INVENTADA 03/08 220,00
18/12 FARMACIA MODELO 58,90
19/12 ESTORNO FARMACIA MODELO -18,90
Lançamentos internacionais
21/12 STREAMING EXEMPLO USD 12,00 Cotação 5,50 66,00
21/12 IOF COMPRA INTERNACIONAL 2,90
27/12 VIAGENS IMAGINARIAS 01/05 371,00
Total de lançamentos 1.012,35
Compras parceladas a vencer nas próximas faturas
13/12 LOJA DE MOVEIS INVENTADA 04/08 220,00
27/12 VIAGENS IMAGINARIAS 02/05 371,00
Encerramento da próxima fatura 03/02/2027`

/** Cada dado em uma linha, sem a palavra que os leitores procuram: só entra com o Claude. */
export const DIFICIL = `COOPERATIVA MODELO Cartão Verde
Cliente PESSOA EXEMPLO
Rua Inventada, 123 CEP 00000-000
CPF ${'000.000'}.000-00
Cartão 5555 4444 3333 7788
Você deve pagar
R$ 512,35 até 12 de janeiro de 2027
11 de dezembro
SUPERMERCADO FICTICIO
R$ 312,45
13 de dezembro
LOJA DE MOVEIS INVENTADA
parcela 3 de 8
R$ 220,00
18 de dezembro
ESTORNO FARMACIA MODELO
R$ 20,10
PAGAMENTO RECEBIDO
R$ 640,00`

/** O que o Claude responderia para DIFICIL. Aqui a resposta é escrita à mão. */
export const RESPOSTA = {
  vencimento: '12/01/2027', total: '512,35', total_linha: 7,
  lancamentos: [
    { linha: 10, tipo: 'compra', data: '11/12', descricao: 'SUPERMERCADO FICTICIO', valor: '312,45', parcela: null },
    { linha: 14, tipo: 'compra', data: '13/12', descricao: 'LOJA DE MOVEIS INVENTADA', valor: '220,00', parcela: '3/8' },
    { linha: 17, tipo: 'estorno', data: '18/12', descricao: 'ESTORNO FARMACIA MODELO', valor: '20,10', parcela: null },
    { linha: 19, tipo: 'pagamento', data: null, descricao: 'PAGAMENTO RECEBIDO', valor: '640,00', parcela: null },
  ],
}

/** Planilhas: [aba, linhas]. Datas como texto ISO. */
export const PLANILHAS = {
  modelo: [
    ['Cartões', [['Cartão', 'Final', 'Vencimento', 'Melhor dia', 'Limite'], ['Cartão Azul', 4321, 5, 26, 8000]]],
    ['Lançamentos', [['Mês', 'Cartão', 'Estabelecimento', 'Descrição', 'Data', 'Valor', 'Parcela', 'Total', 'Recorrente', 'Categoria'],
      ['2026-11', 'Cartão Azul', 'Notebook Fictício', 'trabalho', '2026-11-03', 419.9, 1, 3, null, 'Trabalho'],
      ['2026-12', 'Cartão Azul', 'Notebook Fictício', null, '2026-11-03', 419.9, 2, 3, null, 'Trabalho'],
      ['2026-12', 'Cartão Azul', 'Streaming Fictício', null, null, '39,90', null, null, 'Sim', 'Assinaturas'],
      ['2026-12', 'Cartão Azul', null, null, null, 10]]],
    ['Contas', [['Banco', 'Apelido', 'Saldo', 'Cheque'], ['Banco Exemplo', 'Principal', '1.250,75', 500]]],
    ['Despesas', [['Mês', 'Descrição', 'Conta', 'Dia', 'Valor', 'Variável', 'Situação'],
      ['2026-11', 'Aluguel Exemplo', 'Banco Exemplo', 10, 1600, 'Não', 'Pago'],
      ['2026-12', 'Aluguel Exemplo', 'Banco Exemplo', 31, 1650, 'Não', 'Previsto'],
      ['2026-12', 'Luz Fictícia', null, 15, 200, 'Sim', null]]],
    ['Receitas', [['Mês', 'Descrição', 'Previsto', 'Efetivo'], ['2026-12', 'Salário Fictício', 6200, 6150.5]]],
    ['Investimentos', [['Instituição', 'Tipo', 'Indexador', 'Aplicado', 'Atual', 'Aplicado em', 'Resgate'],
      ['Tesouro Inventado', 'Renda fixa', 'IPCA', 10000, 10420.33, '2026-02-10', '2029-05-15']]],
  ],
  antiga: [
    ['Cartão ML', [['Mercado Exemplo', '2026-12', 187.4], ['Geladeira Modelo', '2026-12', 329, '4/6'], ['Streaming Fictício', '2026-12', 39.9, 'REC']]],
    ['2026-11', [['Conta', '', 'Dia', 'Valor', 'Situação'], ['Aluguel Exemplo', null, 10, 1600, 'Pago']]],
    ['2026-12', [['Conta', '', 'Dia', 'Valor', 'Situação'], ['Aluguel Exemplo', null, 10, 1650, null], ['Cartão ML', null, 5, 556.3, null],
      [null, 'Total', null, 2206.3], [null, 'Previsão de Recebimento', null, 6200]]],
  ],
}

/** PDF com o texto dado, uma linha embaixo da outra. Com senha, sai cifrado como o banco manda (RC4 de 40 bits). */
export function pdf(texto, senha) {
  const latin = (t) => t.replace(/−/g, '\x01').replace(/•/g, '\x95').replace(/[()\\]/g, '\\$&')
  // Cada linha sai em dois pedaços, o da direita primeiro: o app precisa pôr na ordem.
  const desenho = texto.split('\n').flatMap((l, i) => {
    const meio = l.indexOf(' ', l.length / 2), y = 800 - i * 14
    const partes = meio < 0 ? [[40, l]] : [[320, l.slice(meio + 1)], [40, l.slice(0, meio)]]
    return partes.map(([x, t]) => `BT /F1 9 Tf ${x} ${y} Td (${latin(t)}) Tj ET`)
  }).join('\n')
  const md5 = (...b) => createHash('md5').update(Buffer.concat(b)).digest()
  const id = Buffer.from('documento-modelo')
  const enche = Buffer.from('28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A', 'hex')
  const completa = Buffer.concat([Buffer.from(senha ?? '', 'latin1'), enche]).subarray(0, 32)
  const O = rc4(md5(completa).subarray(0, 5), completa), P = Buffer.from([0xfc, 0xff, 0xff, 0xff])
  const chave = md5(completa, O, P, id).subarray(0, 5)
  const objetos = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    null,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding<</Type/Encoding/BaseEncoding/WinAnsiEncoding/Differences[1/minus]>>>>',
  ]
  let conteudo = Buffer.from(desenho, 'latin1')
  if (senha) conteudo = rc4(md5(chave, Buffer.from([4, 0, 0, 0, 0])).subarray(0, 10), conteudo)
  objetos[3] = `<</Length ${conteudo.length}>>stream\n${conteudo.toString('latin1')}\nendstream`
  if (senha) objetos.push(`<</Filter/Standard/V 1/R 2/O<${O.toString('hex')}>/U<${rc4(chave, enche).toString('hex')}>/P -4>>`)
  let s = '%PDF-1.4\n'
  const onde = objetos.map((o, i) => { const n = s.length; s += `${i + 1} 0 obj\n${o}\nendobj\n`; return n })
  const xref = s.length
  s += `xref\n0 ${onde.length + 1}\n0000000000 65535 f \n${onde.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`
  s += `trailer<</Size ${onde.length + 1}/Root 1 0 R${senha ? '/Encrypt 6 0 R' : ''}/ID[<${id.toString('hex')}><${id.toString('hex')}>]>>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(s, 'latin1')
}

function rc4(chave, dados) {
  const s = Uint8Array.from({ length: 256 }, (_, i) => i)
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + chave[i % chave.length]) & 255; [s[i], s[j]] = [s[j], s[i]] }
  let i = 0, j = 0
  return Buffer.from(dados.map((b) => { i = (i + 1) & 255; j = (j + s[i]) & 255; [s[i], s[j]] = [s[j], s[i]]; return b ^ s[(s[i] + s[j]) & 255] }))
}
