/**
 * Plugin Cordis de rotação de chaves para o DeepSeek Harness.
 *
 * Encaixe (seams oficiais, sem remendar núcleo):
 * - ouve a waterfall `agent/request-error` (a mesma do `dsh-llm-retry`): em
 *   RATE_LIMIT/QUOTA/erro de credencial, põe a chave atual em cooldown pelo
 *   Retry-After e, havendo outra chave com folga, pede `{ kind: 'retry' }`
 *   para o loop repetir o passo já com a próxima chave;
 * - expõe `ctx.marteloKeyRotation` com `acquire(route)` para o adaptador de
 *   rota consultar qual referência de credencial usar em cada pedido.
 *
 * Limitação honesta: os adaptadores atuais do dsh (`llm-pi-ai`,
 * `llm-deepseek-api-key`) resolvem uma única `apiKeyEnv` por rota e ainda não
 * consultam este pool. Até esse seam existir no upstream, monte uma rota por
 * chave (ex.: `nim-1`, `nim-2`) ou use `acquire()` num adaptador próprio; o
 * cooldown/retry e o medidor já funcionam por rota configurada aqui.
 * @module @martelo/dsh-llm-key-rotation
 */

import { KeyRotation, ROTATABLE_CODES } from './core.ts'
import type { RotationConfig } from './core.ts'

export * from './core.ts'

export const name = 'martelo-llm-key-rotation'
export const inject = ['agents']

export type Config = RotationConfig

interface RequestErrorPayload {
  provider: string
  failure: { code: string; providerRetryAfterMs?: number }
  signal?: AbortSignal
}

interface PluginContext {
  on(event: string, listener: (payload: RequestErrorPayload, next: () => Promise<unknown>) => Promise<unknown>): () => void
  effect(fn: () => (() => void) | Promise<void>, label?: string): unknown
  logger?: { warn(...args: unknown[]): void; info(...args: unknown[]): void }
  [key: string]: unknown
}

/**
 * Instala a rotação. A chave "atual" de cada rota é a última entregue por
 * `acquire()` (ou a primeira configurada); ao falhar com código rotacionável
 * ela entra em cooldown e a próxima é escolhida pela folga.
 */
export function apply(ctx: PluginContext, config: Config): KeyRotation {
  const rotation = new KeyRotation(config)
  const current = new Map<string, string>()
  for (const [route, routeConfig] of Object.entries(config.routes)) {
    current.set(route, routeConfig.keys[0].ref)
  }

  const api = {
    rotation,
    /** Referência da próxima chave (reserva a vaga) ou undefined sem folga. */
    acquire(route: string, priority: 'main' | 'background' = 'main'): string | undefined {
      const ref = rotation.acquire(route, priority)
      if (ref) current.set(route, ref)
      return ref
    },
    /** Como acquire, enfileirando quando todas as chaves estão no teto. */
    async acquireAsync(route: string, priority: 'main' | 'background' = 'main'): Promise<string> {
      const ref = await rotation.acquireAsync(route, priority)
      current.set(route, ref)
      return ref
    },
    currentRef: (route: string) => current.get(route),
    meter: (route: string) => rotation.meter(route),
    meters: () => rotation.meters(),
  }
  ctx.marteloKeyRotation = api

  const dispose = ctx.on('agent/request-error', async (payload, next) => {
    const route = payload.provider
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

  ctx.effect(() => () => { dispose() }, 'martelo-llm-key-rotation: dispose')
  return rotation
}

export default apply
