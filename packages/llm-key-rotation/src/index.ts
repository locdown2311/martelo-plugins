/**
 * Plugin Cordis de rotação de chaves para o DeepSeek Harness.
 *
 * O pool é consultado a cada disparo no caminho real: o plugin registra um
 * adaptador OpenAI-compatível próprio em `ctx.llm`
 * (`registerAdapter(providers, adapter)`, contrato `LlmAdapter` do dsh) para
 * cada rota que declara `adapter: { baseURL, models }` — NIM e derivados.
 * A cada requisição o adaptador pede a próxima chave ao pool (rodízio entre
 * contas, teto por chave, fila), resolve a credencial pela seam
 * `ctx.credentials` só na hora, e em 429/quota/credencial põe a chave em
 * cooldown e tenta a próxima dentro da mesma requisição.
 *
 * Rotas sem `adapter` continuam só com cooldown/retry pela waterfall
 * `agent/request-error` (para adaptadores de terceiros) e o medidor.
 * @module @martelo/dsh-llm-key-rotation
 */

import { writeCacheEvent, writeVisionEvent } from './diagnostics.ts'
import { KeyRotation, ROTATABLE_CODES } from './core.ts'
import type { RotationConfig, RouteConfig } from './core.ts'
import { RotatingOpenAiAdapter, nimRoute } from './adapter.ts'
import type { AdapterRouteConfig, AttachmentStore } from './adapter.ts'

export * from './core.ts'
export * from './adapter.ts'

export const name = 'martelo-llm-key-rotation'
export const inject = ['llm']

export interface PluginRouteConfig extends RouteConfig {
  /** Adaptador próprio nesta rota; 'nim' = baseURL da NVIDIA, só modelos. */
  adapter?: AdapterRouteConfig | { nim: true; cacheDiagnostics?: boolean; vision?: AdapterRouteConfig['vision']; models: AdapterRouteConfig['models']; displayName?: string }
}

export interface Config extends Omit<RotationConfig, 'routes'> {
  routes: Record<string, PluginRouteConfig>
}

interface RequestErrorPayload {
  provider: string
  failure: { code: string; providerRetryAfterMs?: number }
  signal?: AbortSignal
}

interface PluginContext {
  on(event: string, listener: (payload: RequestErrorPayload, next: () => Promise<unknown>) => Promise<unknown>): () => void
  effect(fn: () => (() => void) | Promise<void>, label?: string): unknown
  llm?: { registerAdapter(providers: string[], adapter: unknown): () => void; registerConfigurableProviders?(entries: unknown[]): () => void }
  provide?(name: string, value: unknown): () => void
  get?(name: 'attachments'): AttachmentStore | undefined
  get?(name: 'credentials'): { resolve(ref: string): Promise<{ value: string } | undefined> } | undefined
  logger?: { warn(...args: unknown[]): void; info(...args: unknown[]): void }
  [key: string]: unknown
}

function adapterRoutes(config: Config): Record<string, AdapterRouteConfig> {
  const routes: Record<string, AdapterRouteConfig> = {}
  for (const [route, routeConfig] of Object.entries(config.routes)) {
    if (!routeConfig.adapter) continue
    routes[route] = 'nim' in routeConfig.adapter && routeConfig.adapter.nim
      ? { ...nimRoute(routeConfig.adapter.models), vision: routeConfig.adapter.vision, cacheDiagnostics: routeConfig.adapter.cacheDiagnostics, ...(routeConfig.adapter.displayName ? { displayName: routeConfig.adapter.displayName } : {}) }
      : routeConfig.adapter as AdapterRouteConfig
  }
  return routes
}

/**
 * Instala a rotação e, nas rotas com `adapter`, o adaptador próprio em
 * `ctx.llm`. A credencial é resolvida por disparo: seam `ctx.credentials`
 * quando montada (autoritativa), senão a variável de ambiente da referência.
 */
export function apply(ctx: PluginContext, config: Config): KeyRotation {
  const rotation = new KeyRotation(config)
  const current = new Map<string, string>()
  for (const [route, routeConfig] of Object.entries(config.routes)) {
    current.set(route, routeConfig.keys[0].ref)
  }

  const api = {
    rotation,
    acquire(route: string, priority: 'main' | 'background' = 'main'): string | undefined {
      const ref = rotation.acquire(route, priority)
      if (ref) current.set(route, ref)
      return ref
    },
    async acquireAsync(route: string, priority: 'main' | 'background' = 'main'): Promise<string> {
      const ref = await rotation.acquireAsync(route, priority)
      current.set(route, ref)
      return ref
    },
    currentRef: (route: string) => current.get(route),
    meter: (route: string) => rotation.meter(route),
    meters: () => rotation.meters(),
  }
  // ctx.provide: setar ctx.<nome> sem provide lança no Cordis.
  const releaseProvide = ctx.provide ? ctx.provide('marteloKeyRotation', api) : undefined
  if (!ctx.provide) ctx.marteloKeyRotation = api

  const routes = adapterRoutes(config)
  const providers = Object.keys(routes)
  let releaseAdapter: (() => void) | undefined
  if (providers.length > 0) {
    if (!ctx.llm?.registerAdapter) {
      throw new Error('llm-key-rotation: rota com adapter exige o serviço llm do dsh (ctx.llm)')
    }
    const adapter = new RotatingOpenAiAdapter({
      rotation,
      routes,
      logger: ctx.logger,
      onVisionEvent: writeVisionEvent,
      onCacheEvent: writeCacheEvent,
      resolveAttachments: () => ctx.get?.('attachments'),
      resolveCredential: async (ref) => {
        current.set(providers.find((p) => config.routes[p].keys.some((k) => k.ref === ref)) ?? '', ref)
        // credentials é opcional: ctx.get (não ctx.credentials, que sem
        // inject lança) — padrão do postmortem 0001 do dsh.
        const credentials = ctx.get?.('credentials')
        if (credentials?.resolve) {
          const hit = await credentials.resolve(ref).catch(() => undefined)
          if (hit?.value) return hit.value
        }
        return process.env[ref] || undefined
      },
    })
    try {
      releaseAdapter = ctx.llm.registerAdapter(providers, adapter)
    } catch (error) {
      const code = (error as { code?: string }).code
      if (code === 'DUPLICATE_ADAPTER' || /duplicate/i.test((error as Error).message)) {
        ctx.logger?.info?.(`llm-key-rotation: rota(s) ${providers.join(', ')} já têm adaptador registrado; rotação segue só com cooldown/retry`)
      } else throw error
    }
    ctx.logger?.info?.(`llm-key-rotation: adaptador registrado para ${providers.join(', ')}`)
    // Diretório configurável: rota aparece no seletor da GUI. Falha aqui
    // (duplicado etc.) degrada com aviso, nunca quebra a ativação.
    try {
      ctx.llm.registerConfigurableProviders?.(providers.map((provider) => ({
        provider, displayName: provider === 'nim' ? 'NVIDIA NIM (rotação Martelo)' : `${provider} (rotação Martelo)`,
        settingsNs: 'martelo-llm-key-rotation', settingsPath: ['routes', provider],
      })))
    } catch (error) {
      ctx.logger?.info?.(`llm-key-rotation: diretório não registrado (${(error as Error).message})`)
    }
  }

  const dispose = ctx.on('agent/request-error', async (payload, next) => {
    const route = payload.provider
    // Rotas do adaptador próprio já trocaram de chave dentro da requisição;
    // aqui só rotas de adaptadores de terceiros.
    if (routes[route]) return next()
    const ref = current.get(route)
    if (!ref || !ROTATABLE_CODES.has(payload.failure.code) || payload.signal?.aborted) {
      return next()
    }
    const { rotate } = rotation.recordFailure(
      route, ref, payload.failure.code, payload.failure.providerRetryAfterMs,
    )
    if (!rotate) return next()
    const nextRef = api.acquire(route)
    if (!nextRef) return next()
    ctx.logger?.info?.(`llm-key-rotation: rota "${route}" trocou de chave (${payload.failure.code})`)
    return { kind: 'retry' }
  })

  ctx.effect(() => () => { dispose(); releaseAdapter?.(); releaseProvide?.() }, 'martelo-llm-key-rotation: dispose')
  return rotation
}

// Sem `export default`: o Loader do Cordis prefere .default e descartaria
// name/inject (postmortem 0001 do dsh). Plugin é namespace.
