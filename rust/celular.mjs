// Regras do acesso pelo celular, para ligar-celular.mjs, para o instalador (instalar/celular.mjs) e para os testes.
import { Resolver } from 'node:dns/promises'
import { get } from 'node:https'

export const enderecoValido = (e) => /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z]{2,}$/.test(e)

/** Lê da página de login a equipe e o código do aplicativo no Access; é com eles que o túnel confere cada entrada. */
export function lerLogin(situacao, destino, endereco) {
  if (situacao < 300 || situacao > 399 || !destino) return null
  let u
  try { u = new URL(destino) } catch { return null }
  const equipe = u.hostname.match(/^([a-z0-9-]+)\.cloudflareaccess\.com$/)?.[1]
  const codigo = u.searchParams.get('kid')
  if (u.protocol !== 'https:' || !equipe || !/^[0-9a-f]{64}$/.test(codigo ?? '')) return null
  return u.pathname === `/cdn-cgi/access/login/${endereco}` ? { equipe, codigo } : null
}

/** Abre o endereço como um estranho faria: "protegido", "aberto" (respondeu sem login) ou "fora". */
export async function conferirLogin(endereco, buscar = fetch) {
  const achados = []
  // A página e os cofres: uma regra no painel pode proteger só parte do endereço.
  for (const caminho of ['/', '/api/cofres']) {
    let r
    try {
      r = await buscar(`https://${endereco}${caminho}`, { redirect: 'manual', headers: { 'x-boongo': '1' }, signal: AbortSignal.timeout(10_000) })
    } catch {
      return { situacao: 'fora' }
    }
    const l = lerLogin(r.status, r.headers.get('location'), endereco)
    if (!l) return { situacao: 'aberto' }
    achados.push(l)
  }
  return achados[0].codigo === achados[1].codigo ? { situacao: 'protegido', ...achados[0] } : { situacao: 'aberto' }
}

// O roteador pode guardar por até meia hora que o endereço "não existe"; por isso a consulta vai direto à internet.
const nomes = new Resolver({ timeout: 4000, tries: 2 })
nomes.setServers(['1.1.1.1', '8.8.8.8'])
export const buscarDeFora = async (url, { headers, signal }) => {
  const [ip] = await nomes.resolve4(new URL(url).hostname)
  return new Promise((ok, erro) =>
    get(url, { headers, signal, agent: false, lookup: (_, o, volta) => (o.all ? volta(null, [{ address: ip, family: 4 }]) : volta(null, ip, 4)) }, (r) => {
      r.resume()
      ok({ status: r.statusCode, headers: new Headers({ location: r.headers.location ?? '' }) })
    }).on('error', erro),
  )
}

/** O endereço novo pode levar alguns instantes para existir na internet. */
export async function esperarLogin(endereco, buscar, espera = 5000) {
  for (let i = 0; ; i++) {
    const r = await conferirLogin(endereco, buscar)
    if (r.situacao !== 'fora' || i === 24) return r
    if (!i) console.log('Esperando o endereço aparecer na internet. Pode levar até 2 minutos.')
    await new Promise((ok) => setTimeout(ok, espera))
  }
}

/** O que o túnel atende: só este endereço, e só com a prova de login assinada pela Cloudflare. */
export const configuracao = ({ id, endereco, equipe, codigo }) => `# Escrito pelo BoongoMoney ao ligar o celular.
tunnel: ${id}
credentials-file: /etc/cloudflared/tunel.json
ingress:
  - hostname: ${endereco}
    service: http://app:8080
    originRequest:
      access:
        required: true
        teamName: ${equipe}
        audTag:
          - ${codigo}
  - service: http_status:404
`
