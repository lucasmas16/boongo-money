import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { curta, digitar, fatura, formatar, iso, parcelas } from './regras'

interface Gasto { id: number; nome: string; valor: number; detalhe: string }

const CARTOES = [
  { nome: 'Cartão Azul', fechamento: 25, vencimento: 5 },
  { nome: 'Cartão Verde', fechamento: 3, vencimento: 10 },
]
const EXEMPLOS: Gasto[] = [
  { id: 3, nome: 'Mercado Exemplo', valor: 18_740, detalhe: 'Cartão Azul · ontem' },
  { id: 2, nome: 'Farmácia Modelo', valor: 5_290, detalhe: 'Cartão Verde · 20/12' },
  { id: 1, nome: 'Streaming Fictício', valor: 3_990, detalhe: 'Cartão Azul · 18/12' },
]

function dia(atras: number): string {
  const d = new Date()
  d.setDate(d.getDate() - atras)
  return iso(d)
}

export function App() {
  const [gastos, setGastos] = useState(EXEMPLOS)
  const [aberta, setAberta] = useState(false)
  const [novo, setNovo] = useState<Gasto | null>(null)
  const botao = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!novo) return
    const t = setTimeout(() => setNovo(null), 6000)
    return () => clearTimeout(t)
  }, [novo])

  const fechar = () => {
    setAberta(false)
    botao.current?.focus()
  }

  return (
    <main className="app">
      <div className="topo"><h1><b>Boongo</b>Money</h1><span>dados de exemplo</span></div>
      <section className="total">
        <p>Lançado nos cartões</p>
        <strong data-teste="total">{formatar(gastos.reduce((s, g) => s + g.valor, 0))}</strong>
      </section>
      <h2>Últimos lançamentos</h2>
      <ul className="lista">
        {gastos.map((g) => (
          <li key={g.id} className={g.id === novo?.id ? 'novo' : ''}>
            <span className="icone" aria-hidden="true">{g.nome.charAt(0)}</span>
            <div><span className="nome">{g.nome}</span><small>{g.detalhe}</small></div>
            <span className="valor">{formatar(g.valor)}</span>
          </li>
        ))}
      </ul>
      <button ref={botao} className="fab" onClick={() => setAberta(true)}>+ Lançar</button>
      {novo && (
        <div className="aviso" role="status">
          <span>Gasto lançado</span>
          <button onClick={() => { setGastos((l) => l.filter((g) => g.id !== novo.id)); setNovo(null) }}>Desfazer</button>
        </div>
      )}
      {aberta && (
        <Folha
          onFechar={fechar}
          onSalvar={(g) => {
            const gasto = { ...g, id: Math.max(0, ...gastos.map((x) => x.id)) + 1 }
            setGastos([gasto, ...gastos])
            setNovo(gasto)
            fechar()
          }}
        />
      )}
    </main>
  )
}

function Folha({ onFechar, onSalvar }: { onFechar: () => void; onSalvar: (g: Omit<Gasto, 'id'>) => void }) {
  const [valor, setValor] = useState(0)
  const [nome, setNome] = useState('')
  const [cartao, setCartao] = useState(0)
  const [quando, setQuando] = useState<'hoje' | 'ontem' | 'outro'>('hoje')
  const [outroDia, setOutroDia] = useState(() => dia(2))
  const [vezes, setVezes] = useState(1)
  const [tentou, setTentou] = useState(false)

  const data = quando === 'hoje' ? dia(0) : quando === 'ontem' ? dia(1) : outroDia
  const erroValor = tentou && valor === 0
  const erroNome = tentou && !nome.trim()
  const c = CARTOES[cartao]
  const [primeira, demais] = parcelas(valor, vezes)

  function salvar(e: FormEvent) {
    e.preventDefault()
    setTentou(true)
    if (valor === 0 || !nome.trim() || !data) return
    onSalvar({ nome: nome.trim(), valor, detalhe: `${c.nome} · ${quando === 'outro' ? curta(data) : quando}${vezes > 1 ? ` · ${vezes}x` : ''}` })
  }

  return (
    <div onKeyDown={(e) => e.key === 'Escape' && onFechar()}>
      <div className="fundo" onClick={onFechar} />
      <form className="folha" role="dialog" aria-modal="true" aria-labelledby="titulo" onSubmit={salvar} noValidate>
        <div className="alca" />
        <header>
          <h2 id="titulo">Lançar gasto</h2>
          <button type="button" className="fechar" aria-label="Fechar" onClick={onFechar}>✕</button>
        </header>
        <div className="campo grande">
          <label htmlFor="valor">Valor</label>
          <input
            id="valor" inputMode="numeric" autoComplete="off" autoFocus
            value={formatar(valor)} onChange={(e) => setValor(digitar(e.target.value))}
            aria-invalid={erroValor} aria-describedby={erroValor ? 'erro-valor' : undefined}
          />
          {erroValor && <p className="erro" id="erro-valor">Informe o valor.</p>}
        </div>
        <div className="campo">
          <label htmlFor="nome">Onde foi?</label>
          <input
            id="nome" autoComplete="off" placeholder="Ex.: Mercado"
            value={nome} onChange={(e) => setNome(e.target.value)}
            aria-invalid={erroNome} aria-describedby={erroNome ? 'erro-nome' : undefined}
          />
          {erroNome && <p className="erro" id="erro-nome">Informe o lugar.</p>}
        </div>
        <div className="campo" role="group" aria-labelledby="r-cartao">
          <span className="rotulo" id="r-cartao">Cartão</span>
          <div className="opcoes">
            {CARTOES.map((x, i) => (
              <button key={x.nome} type="button" aria-pressed={i === cartao} onClick={() => setCartao(i)}>{x.nome}</button>
            ))}
          </div>
        </div>
        <div className="campo" role="group" aria-labelledby="r-quando">
          <span className="rotulo" id="r-quando">Quando</span>
          <div className="opcoes">
            {([['hoje', 'Hoje'], ['ontem', 'Ontem'], ['outro', 'Outro dia']] as const).map(([v, rotulo]) => (
              <button key={v} type="button" aria-pressed={v === quando} onClick={() => setQuando(v)}>{rotulo}</button>
            ))}
          </div>
        </div>
        {quando === 'outro' && (
          <div className="campo">
            <label htmlFor="data">Data da compra</label>
            <input id="data" type="date" value={outroDia} onChange={(e) => setOutroDia(e.target.value)} />
          </div>
        )}
        <div className="campo" role="group" aria-labelledby="r-vezes">
          <span className="rotulo" id="r-vezes">Parcelas</span>
          <div className="passo">
            <button type="button" aria-label="Menos parcelas" disabled={vezes === 1} onClick={() => setVezes(vezes - 1)}>−</button>
            <span aria-live="polite">{vezes === 1 ? 'À vista' : `${vezes}x`}</span>
            <button type="button" aria-label="Mais parcelas" disabled={vezes === 24} onClick={() => setVezes(vezes + 1)}>+</button>
          </div>
        </div>
        <p className="resumo" data-teste="resumo">
          {vezes === 1 ? formatar(valor) : `${vezes}x: 1ª de ${formatar(primeira)}, demais de ${formatar(demais)}`}
          {data && ` · fatura de ${fatura(data, c.fechamento, c.vencimento)}`}
        </p>
        <button className="salvar">Salvar gasto</button>
      </form>
    </div>
  )
}
