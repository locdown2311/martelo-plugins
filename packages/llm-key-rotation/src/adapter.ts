/**
 * Adaptador OpenAI-compatível próprio, registrado em `ctx.llm` pelo contrato
 * de adaptador do dsh (`LlmAdapter`: providerInfo/listModels/resolveModel/
 * stream emitindo StreamChunk). É ele que põe o pool no caminho real: a cada
 * disparo, `acquireAsync()` escolhe a chave da próxima conta (rodízio, teto
 * por chave na janela deslizante, fila quando todas no teto), a credencial é
 * resolvida pela seam do dsh só na hora do pedido, e 429/quota/credencial
 * põem a chave em cooldown e tentam a próxima dentro da mesma requisição —
 * desde que nenhum chunk tenha sido emitido ainda (depois do primeiro chunk,
 * trocar duplicaria saída; aí o erro sobe para o loop do dsh).
 *
 * Serve NIM e derivados: qualquer endpoint Chat Completions compatível
 * (`POST {baseURL}/chat/completions`, SSE `data:`), com tool calls e usage.
 */

import { KeyRotation } from './core.ts'

export interface AdapterModelConfig {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
}

export interface AdapterRouteConfig {
  /** Nome de exibição da rota (padrão: a chave da rota). */
  displayName?: string
  /** Base OpenAI-compatível, ex.: https://integrate.api.nvidia.com/v1 */
  baseURL: string
  models: AdapterModelConfig[]
  /** Headers extras (nunca segredo aqui; segredo é a referência da chave). */
  headers?: Record<string, string>
  /** Tentativas com chaves diferentes por requisição (padrão: nº de chaves). */
  maxKeyAttempts?: number
}

/** Resolve o valor de uma referência de credencial na hora do disparo. */
export type CredentialResolver = (ref: string) => Promise<string | undefined>

export interface GenerateOptionsLike {
  provider: string
  model: string
  messages: readonly MessageLike[]
  system?: string
  tools?: readonly { name: string; description: string; parameters: Record<string, unknown> }[]
  temperature?: number
  maxTokens?: number
  stop?: string[]
  signal?: AbortSignal
  purpose?: string
  reasoningEffort?: string
}

export interface MessageLike {
  role: string
  content: readonly BlockLike[]
  toolCallId?: string
  isError?: boolean
}

export interface BlockLike {
  type: string
  text?: string
  id?: string
  name?: string
  arguments?: string
  [key: string]: unknown
}

export type StreamChunkLike =
  | { type: 'block-start'; index: number; blockType: string }
  | { type: 'text-delta'; index: number; text: string }
  | { type: 'reasoning-delta'; index: number; text: string }
  | { type: 'tool-call-delta'; index: number; id: string; name?: string; argumentsDelta: string }
  | { type: 'block-end'; index: number; block: BlockLike }
  | { type: 'usage'; usage: { inputTokens: number; outputTokens: number; totalTokens?: number; reasoningTokens?: number } }
  | { type: 'finish'; reason: { kind: string; failure?: { message: string; code: string; status?: number; providerRetryAfterMs?: number } } }

export class AdapterError extends Error {
  readonly code: string
  readonly status?: number
  readonly providerRetryAfterMs?: number
  constructor(message: string, code: string, status?: number, providerRetryAfterMs?: number) {
    super(message)
    this.name = 'LlmError'
    this.code = code
    this.status = status
    this.providerRetryAfterMs = providerRetryAfterMs
    ;(this as { failure?: unknown }).failure = {
      message, code,
      ...(status === undefined ? {} : { status }),
      ...(providerRetryAfterMs === undefined ? {} : { providerRetryAfterMs }),
    }
  }
}

const NIM_BASE_URL = 'https://integrate.api.nvidia.com/v1'

/** Rota NIM pronta: só declarar modelos; baseURL é a da NVIDIA. */
export function nimRoute(models: AdapterModelConfig[]): AdapterRouteConfig {
  return { displayName: 'NVIDIA NIM (rotação de chaves)', baseURL: NIM_BASE_URL, models }
}

function textOf(blocks: readonly BlockLike[]): string {
  return blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('')
}

/** Mensagens do dsh → Chat Completions (system/developer/user/assistant/tool). */
export function toWireMessages(options: GenerateOptionsLike): Record<string, unknown>[] {
  const wire: Record<string, unknown>[] = []
  if (options.system) wire.push({ role: 'system', content: options.system })
  for (const message of options.messages) {
    if (message.role === 'tool') {
      wire.push({ role: 'tool', tool_call_id: message.toolCallId ?? '', content: textOf(message.content) })
      continue
    }
    if (message.role === 'assistant') {
      const toolCalls = message.content.filter((b) => b.type === 'tool-call').map((b) => ({
        id: b.id ?? '', type: 'function',
        function: { name: b.name ?? '', arguments: b.arguments ?? '{}' },
      }))
      const text = textOf(message.content)
      wire.push({
        role: 'assistant',
        content: text || null,
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      })
      continue
    }
    const role = message.role === 'developer' ? 'system' : message.role
    const text = textOf(message.content)
    if (text) wire.push({ role, content: text })
  }
  return wire
}

export const REASONING_EFFORTS = [
  { id: 'off', name: 'Off' }, { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' },
] as const
function reasoningWire(effort: string): Record<string, unknown> {
  if (effort === 'off') return { chat_template_kwargs: { enable_thinking: false } }
  return { reasoning_effort: effort, chat_template_kwargs: { enable_thinking: true } }
}
export function toWireBody(options: GenerateOptionsLike, route: AdapterRouteConfig): Record<string, unknown> {
  const model = route.models.find((m) => m.id === options.model)
  return {
    model: options.model,
    messages: toWireMessages(options),
    stream: true,
    stream_options: { include_usage: true },
    ...(options.tools?.length
      ? { tools: options.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) }
      : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...((options.maxTokens ?? model?.maxTokens) !== undefined ? { max_tokens: options.maxTokens ?? model?.maxTokens } : {}),
    ...(options.stop?.length ? { stop: options.stop } : {}),
    ...(options.reasoningEffort ? reasoningWire(options.reasoningEffort) : {}),
  }
}

/** HTTP → código da taxonomia do dsh. */
export function failureCodeFor(status: number, bodyText: string): string {
  if (status === 429) return /quota|exceeded|billing/iu.test(bodyText) ? 'QUOTA' : 'RATE_LIMIT'
  if (status === 401 || status === 403) return 'INVALID_CREDENTIAL'
  if (status === 404) return 'UNKNOWN_MODEL'
  if (status >= 500) return 'PROVIDER_ERROR'
  return 'INVALID_REQUEST'
}

export function parseRetryAfterMs(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined
  const seconds = Number(header)
  if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds * 1000)
  const at = Date.parse(header)
  return Number.isFinite(at) && at > now ? at - now : undefined
}

interface WireDelta {
  content?: string | null
  reasoning_content?: string | null
  tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[]
}

/**
 * Traduz o SSE Chat Completions para StreamChunk do dsh. Blocos: reasoning,
 * texto e cada tool call ganham índice próprio na ordem de aparição.
 */
export async function* parseSseStream(
  body: AsyncIterable<Uint8Array>,
  signal?: AbortSignal,
): AsyncIterable<StreamChunkLike> {
  const decoder = new TextDecoder()
  let buffer = ''
  let nextIndex = 0
  const open = new Map<string, { index: number; block: BlockLike }>()
  let finishKind = 'stop'
  let usage: StreamChunkLike | undefined

  const ensure = function* (key: string, blockType: string, block: BlockLike): Iterable<StreamChunkLike> {
    if (!open.has(key)) {
      const index = nextIndex++
      open.set(key, { index, block })
      yield { type: 'block-start', index, blockType }
    }
  }

  for await (const bytes of body) {
    if (signal?.aborted) throw new AdapterError('requisição abortada', 'ABORTED')
    buffer += decoder.decode(bytes, { stream: true })
    let cut: number
    while ((cut = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, cut).trim()
      buffer = buffer.slice(cut + 1)
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data === '[DONE]') continue
      let parsed: {
        choices?: { delta?: WireDelta; finish_reason?: string | null }[]
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } }
        error?: { message?: string }
      }
      try { parsed = JSON.parse(data) } catch { continue }
      if (parsed.error?.message) throw new AdapterError(parsed.error.message, 'PROVIDER_ERROR')
      if (parsed.usage) {
        usage = {
          type: 'usage',
          usage: {
            inputTokens: parsed.usage.prompt_tokens ?? 0,
            outputTokens: parsed.usage.completion_tokens ?? 0,
            ...(parsed.usage.total_tokens !== undefined ? { totalTokens: parsed.usage.total_tokens } : {}),
            ...(parsed.usage.completion_tokens_details?.reasoning_tokens !== undefined
              ? { reasoningTokens: parsed.usage.completion_tokens_details.reasoning_tokens } : {}),
          },
        }
      }
      const choice = parsed.choices?.[0]
      if (!choice) continue
      const delta = choice.delta ?? {}
      if (delta.reasoning_content) {
        yield* ensure('reasoning', 'reasoning', { type: 'reasoning', text: '' })
        const entry = open.get('reasoning') as { index: number; block: BlockLike }
        entry.block.text = (entry.block.text ?? '') + delta.reasoning_content
        yield { type: 'reasoning-delta', index: entry.index, text: delta.reasoning_content }
      }
      if (delta.content) {
        yield* ensure('text', 'text', { type: 'text', text: '' })
        const entry = open.get('text') as { index: number; block: BlockLike }
        entry.block.text = (entry.block.text ?? '') + delta.content
        yield { type: 'text-delta', index: entry.index, text: delta.content }
      }
      for (const call of delta.tool_calls ?? []) {
        const key = `tool:${call.index ?? 0}`
        yield* ensure(key, 'tool-call', { type: 'tool-call', id: call.id ?? '', name: call.function?.name ?? '', arguments: '' })
        const entry = open.get(key) as { index: number; block: BlockLike }
        if (call.id) entry.block.id = call.id
        if (call.function?.name) entry.block.name = call.function.name
        const argsDelta = call.function?.arguments ?? ''
        entry.block.arguments = (entry.block.arguments ?? '') + argsDelta
        yield {
          type: 'tool-call-delta', index: entry.index, id: String(entry.block.id ?? ''),
          ...(call.function?.name ? { name: call.function.name } : {}),
          argumentsDelta: argsDelta,
        }
      }
      if (choice.finish_reason) {
        finishKind = choice.finish_reason === 'tool_calls' ? 'tool-calls'
          : choice.finish_reason === 'length' ? 'max-tokens' : 'stop'
      }
    }
  }
  for (const { index, block } of [...open.values()].sort((a, b) => a.index - b.index)) {
    yield { type: 'block-end', index, block }
  }
  if (usage) yield usage
  yield { type: 'finish', reason: { kind: finishKind } }
}

export interface AdapterDeps {
  rotation: KeyRotation
  routes: Record<string, AdapterRouteConfig>
  resolveCredential: CredentialResolver
  fetchImpl?: typeof fetch
  logger?: { info(...args: unknown[]): void; warn(...args: unknown[]): void }
}

/**
 * Adaptador no formato do `LlmAdapter` do dsh (estrutural: sem importar o
 * pacote, para o plugin instalar fora do monorepo deles).
 */
export class RotatingOpenAiAdapter {
  private readonly deps: AdapterDeps

  constructor(deps: AdapterDeps) {
    for (const [route, config] of Object.entries(deps.routes)) {
      if (!/^https?:\/\//u.test(config.baseURL)) throw new Error(`llm-key-rotation: baseURL inválida na rota "${route}"`)
      if (!config.models?.length) throw new Error(`llm-key-rotation: rota "${route}" sem modelos`)
    }
    this.deps = deps
  }

  providerInfo(provider: string): { id: string; name: string } {
    return { id: provider, name: this.deps.routes[provider]?.displayName ?? provider }
  }

  /** O runtime chama no registro da rota (prepareRoutes); undefined = política padrão. */
  providerRetryPolicy(_provider: string): undefined {
    return undefined
  }

  /** Sem precificação de imagem: o medidor usa a estimativa neutra dele. */
  imageRequestPricing(_provider: string, _model: string): undefined {
    return undefined
  }

  /** Sem projeção própria: a imagem vai nas dimensões/bytes originais. */
  imageRequestTarget(
    _provider: string,
    _model: string,
    image: { width: number; height: number; bytes: number },
  ): { width: number; height: number; maxImageBytes: number; imageTargetBytes: number } {
    return { width: image.width, height: image.height, maxImageBytes: image.bytes, imageTargetBytes: image.bytes }
  }

  /**
   * O runtime despacha por aqui (llm.prepareCall/stream), não direto no
   * stream: sem este método o primeiro disparo quebra. Equivale ao da
   * classe base LlmAdapter, que este adaptador estrutural não herda.
   */
  async prepareCall(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<{ model: Record<string, unknown>; stream: (options: GenerateOptionsLike) => AsyncIterable<StreamChunkLike> }> {
    signal?.throwIfAborted()
    return {
      model: await this.resolveModel(provider, model),
      stream: (options) => this.stream(options),
    }
  }

  async listModels(provider: string): Promise<{ provider: string; id: string; name: string; inputModalities: string[] }[]> {
    return (this.deps.routes[provider]?.models ?? []).map((m) => ({
      provider, id: m.id, name: m.name ?? m.id, inputModalities: ['text'],
    }))
  }

  async resolveModel(provider: string, model: string): Promise<Record<string, unknown>> {
    const found = this.deps.routes[provider]?.models.find((m) => m.id === model)
    return {
      provider, id: model, name: found?.name ?? model, inputModalities: ['text'],
      ...(found?.contextWindow ? { context: { contextWindow: found.contextWindow } } : {}),
      ...(found?.maxTokens ? { defaultMaxTokens: found.maxTokens } : {}),
      reasoning: { efforts: REASONING_EFFORTS.map((e) => ({ ...e })), defaultEffort: 'medium' },
    }
  }

  async *stream(options: GenerateOptionsLike): AsyncIterable<StreamChunkLike> {
    const route = this.deps.routes[options.provider]
    if (!route) throw new AdapterError(`rota "${options.provider}" não é deste adaptador`, 'NO_ADAPTER')
    const fetchImpl = this.deps.fetchImpl ?? fetch
    const body = JSON.stringify(toWireBody(options, route))
    const maxAttempts = route.maxKeyAttempts ?? Number.POSITIVE_INFINITY
    let attempts = 0
    let lastError: AdapterError | undefined

    while (attempts < maxAttempts) {
      attempts += 1
      // O pool decide a conta deste disparo: rodízio + teto + fila.
      const ref = await this.deps.rotation.acquireAsync(options.provider)
      const secret = await this.deps.resolveCredential(ref)
      if (!secret) {
        const { rotate } = this.deps.rotation.recordFailure(options.provider, ref, 'MISSING_CREDENTIAL')
        lastError = new AdapterError(`credencial "${ref}" não resolvida — cadastre ${ref} no cofre de credenciais do dsh ou na variável de ambiente ${ref}`, 'MISSING_CREDENTIAL')
        if (rotate && attempts < maxAttempts) continue
        throw lastError
      }
      let response: Response
      try {
        response = await fetchImpl(`${route.baseURL.replace(/\/+$/u, '')}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'user-agent': process.env.DSH_USER_AGENT_SUFFIX
              ? `deepseek-harness (+https://github.com/deepseek-ai/deepseek-harness) ${process.env.DSH_USER_AGENT_SUFFIX}`
              : 'deepseek-harness (+https://github.com/deepseek-ai/deepseek-harness)',
            authorization: `Bearer ${secret}`,
            ...(route.headers ?? {}),
          },
          body,
          signal: options.signal,
        })
      } catch (error) {
        if (options.signal?.aborted) throw new AdapterError('requisição abortada', 'ABORTED')
        throw new AdapterError(`falha de rede para ${options.provider}: ${(error as Error).message}`, 'NETWORK')
      }
      if (!response.ok || !response.body) {
        const text = await response.text().catch(() => '')
        const code = failureCodeFor(response.status, text)
        const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'))
        const { rotate } = this.deps.rotation.recordFailure(options.provider, ref, code, retryAfterMs)
        lastError = new AdapterError(
          `${options.provider} respondeu ${response.status}${text ? `: ${text.slice(0, 200)}` : ''}`,
          code, response.status, retryAfterMs,
        )
        if (rotate && attempts < maxAttempts) {
          this.deps.logger?.info(`llm-key-rotation: ${options.provider} ${code} numa conta, tentando a próxima`)
          continue
        }
        throw lastError
      }
      // Sucesso: streaming íntegro. Erro no meio do stream sobe (já houve
      // saída; trocar de chave duplicaria). Usage alimenta o medidor.
      let tokens = 0
      try {
        for await (const chunk of parseSseStream(response.body as AsyncIterable<Uint8Array>, options.signal)) {
          if (chunk.type === 'usage') tokens = chunk.usage.totalTokens ?? chunk.usage.inputTokens + chunk.usage.outputTokens
          yield chunk
        }
      } catch (error) {
        if (error instanceof AdapterError && error.code === 'ABORTED') throw error
        this.deps.rotation.recordFailure(options.provider, ref, 'PROVIDER_ERROR')
        throw error
      }
      this.deps.rotation.recordSuccess(options.provider, ref, tokens)
      return
    }
    throw lastError ?? new AdapterError(`sem chave disponível para "${options.provider}"`, 'RATE_LIMIT')
  }
}
