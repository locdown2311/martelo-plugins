import { createHash } from 'node:crypto'
import { parseBing, parseDuck, parseSearx } from './parse.ts'
import type { Source } from './parse.ts'

export const name = 'martelo-web-search'
export const inject = ['web']

type Engine = 'bing' | 'duckduckgo' | 'searxng'
export interface Config {
  engines?: Engine[]
  searxngUrl?: string
  timeoutMs?: number
  cacheSeconds?: number
}
interface Request { query: string; maxResults?: number; llmProvider?: string }
interface Result { sources: Source[]; truncated: boolean }
interface Host {
  web: { registerSearchProvider(provider: ReturnType<typeof createProvider>): () => void }
}

function bounded(value: number, min: number, max: number, field: string) {
  if (!Number.isInteger(value) || value < min || value > max) throw Error('Martelo Web: ' + field + ' inválido')
  return value
}

function searxEndpoint(raw: string) {
  const url = new URL(raw)
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) {
    throw Error('Martelo Web: use HTTPS ou HTTP local, sem credenciais na URL do SearXNG')
  }
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/search$/, '') + '/search'
  return url.href
}

async function readBounded(response: Response, signal: AbortSignal) {
  if (!response.body) throw Error('sem resposta')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  try {
    for (;;) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      if (done) return text + decoder.decode()
      size += value.byteLength
      if (size > 1_500_000) throw Error('resposta grande demais')
      text += decoder.decode(value, { stream: true })
    }
  } finally { await reader.cancel().catch(() => {}) }
}

export function createProvider(config: Config = {}, request: typeof fetch = fetch) {
  const timeout = bounded(config.timeoutMs ?? 6500, 500, 30000, 'timeoutMs')
  const ttl = bounded(config.cacheSeconds ?? 300, 0, 3600, 'cacheSeconds') * 1000
  const endpoint = config.searxngUrl ? searxEndpoint(config.searxngUrl) : undefined
  // Configurar uma instância própria nunca autoriza repassar consultas a serviços públicos.
  const engines: Engine[] = config.engines ?? (endpoint ? ['searxng'] : ['bing', 'duckduckgo'])
  if (!Array.isArray(engines) || !engines.length || engines.length > 3 ||
      new Set(engines).size !== engines.length || engines.some(e => !['bing','duckduckgo','searxng'].includes(e)) ||
      (engines.includes('searxng') && !endpoint)) throw Error('Martelo Web: verifique engines e searxngUrl')
  const cache = new Map<string, { expires: number; sources: Source[] }>()
  const cooldown = new Map<Engine, number>()
  const backends = {
    bing: { url: 'https://www.bing.com/search?format=rss', parse: parseBing },
    duckduckgo: { url: 'https://html.duckduckgo.com/html/', parse: parseDuck },
    searxng: { url: endpoint + '?format=json', parse: parseSearx },
  }

  async function search(input: Request, signal?: AbortSignal): Promise<Result> {
    signal?.throwIfAborted()
    const query = input.query.trim()
    if (!query || query.length > 2048) throw Error('Martelo Web: informe uma consulta de 1 a 2048 caracteres')
    const limit = bounded(input.maxResults ?? 50, 0, Number.MAX_SAFE_INTEGER, 'maxResults')
    if (!limit) return { sources: [], truncated: false }
    const result = (sources: Source[]) => ({
      sources: sources.slice(0, limit).map(s => ({ ...s })), truncated: sources.length > limit,
    })
    const key = createHash('sha256').update(query).digest('hex')
    const hit = cache.get(key)
    if (hit && hit.expires > Date.now()) return result(hit.sources)
    cache.delete(key)
    const failures: string[] = []
    let empty = false
    for (const engine of engines) {
      if ((cooldown.get(engine) ?? 0) > Date.now()) {
        failures.push(engine + ' em espera')
        continue
      }
      const backend = backends[engine]
      const url = new URL(backend.url)
      url.searchParams.set('q', query)
      const deadline = AbortSignal.timeout(timeout)
      const attempt = signal ? AbortSignal.any([signal, deadline]) : deadline
      let reason = 'resposta inválida ou falha de rede'
      try {
        const response = await request(url, {
          signal: attempt, redirect: 'error', credentials: 'omit',
          headers: { 'User-Agent': 'MarteloSearch/0.3.18 (https://github.com/locdown2311/martelo-plugins)' },
        })
        if (response.status !== 200) {
          reason = 'HTTP ' + response.status
          if ([202,403,429,503].includes(response.status)) {
            const retry = response.headers.get('retry-after')
            const until = retry && /^\d+$/.test(retry) ? Date.now() + Number(retry)*1000 : Date.parse(retry ?? '')
            cooldown.set(engine, Math.max(Date.now()+60000, until || 0))
          }
          await response.body?.cancel()
          failures.push(engine + ' ' + reason)
          continue
        }
        const body = await readBounded(response, attempt)
        if (engine === 'duckduckgo' && /anomaly\.js|challenge-form/i.test(body)) {
          cooldown.set(engine, Date.now()+300000)
          failures.push('duckduckgo requer verificação')
          continue
        }
        attempt.throwIfAborted()
        const rows = backend.parse(body)
        const sources = [...new Map(rows.map(row => [row.url, row])).values()]
        if (!sources.length) {
          if (engine === 'searxng' || /no-results|no results found/i.test(body) ||
              (engine === 'bing' && !/<item\b/i.test(body))) empty = true
          failures.push(engine + ' sem resultados utilizáveis')
          continue
        }
        if (ttl) {
          if (cache.size >= 128) cache.delete(cache.keys().next().value!)
          cache.set(key, { expires: Date.now() + ttl, sources })
        }
        return result(sources)
      } catch {
        signal?.throwIfAborted()
        if (deadline.aborted) reason = 'tempo esgotado'
        failures.push(engine + ' ' + reason)
      }
    }
    signal?.throwIfAborted()
    if (empty) return result([])
    throw Error('Martelo Web: pesquisa indisponível (' + failures.join(', ') + ')')
  }
  return {
    id: 'martelo-web', title: 'Martelo Web',
    description: {
      en: 'No API key required · ' + engines.join(' → '),
      pt: 'Busca sem chave de API · ' + engines.join(' → '),
    },
    available: () => true,
    search,
  }
}

// O registro do DSH é vinculado ao ciclo de vida do plugin por ctx.web.
export function apply(ctx: Host, config: Config = {}) {
  ctx.web.registerSearchProvider(createProvider(config))
}
