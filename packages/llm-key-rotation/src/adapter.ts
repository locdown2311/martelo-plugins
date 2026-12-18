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

import { capabilities, describe, reasoningParams } from './capabilities.ts'
import { VisionReader, visionPrompt } from './vision.ts'
import type { VisionConfig, VisionResult } from './vision.ts'
import { cacheEvent, normalizeUsage } from './usage.ts'
import type { CacheEvent, TokenUsage, WireUsage } from './usage.ts'
import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { visionFailure } from './diagnostics.ts'
import type { VisionEvent } from './diagnostics.ts'
import { KeyRotation } from './core.ts'

export interface AdapterModelConfig {
  id: string
  name?: string
  contextWindow?: number
  maxTokens?: number
}

export interface AdapterRouteConfig {
  cacheDiagnostics?: boolean
  vision?: VisionConfig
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
  sessionId?: string
  provider: string
  model: string
  messages: readonly MessageLike[]
  system?: string
  tools?: readonly { deferLoading?: boolean; name: string; description: string; parameters: Record<string, unknown> }[]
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

export interface ImageRef {
  attachmentId: string
  mediaType: string
  bytes: number
  width: number
  height: number
  name?: string
}

export interface AttachmentStore {
  readImageRequest(ref: ImageRef, target: { width: number; height: number; maxImageBytes: number; imageTargetBytes: number },
    signal?: AbortSignal): Promise<{ data: Uint8Array; mediaType: string }>
}

export interface BlockLike {
  attachment?: ImageRef
  offloaded?: boolean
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
  | { type: 'usage'; usage: TokenUsage }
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

// Cópia de reserva das capacidades publicadas pela NVIDIA em 17/12/2026.
// As consultas online têm prioridade. Não confundir contexto com max_tokens.
const NIM_DEFAULTS = new Map<string, number>([
  ['meta/llama-3.3-70b-instruct', 131072],
  ['qwen/qwen4-35b-a3b', 1048576],
  ['nvidia/nemotron-3.5-decision-8b', 131072],
  ['thinkingmachines/inkling-2-mini', 1048576],
  ['thinkingmachines/inkling-2-small', 1048576],
  ['moonshotai/kimi-k3.1-pro', 1048576],
  ['nvidia/nemotron-3.5-bolt-e4b', 65536],
  ['minimaxai/minimax-m3.1-flash', 262144],
  ['stepfun-ai/step-5-preview', 1048576],
  ['z-ai/glm-5-3-flash', 1048576],
  ['nvidia/nemotron-3.5-lightning-30b-a3b', 1048576],
  ['nvidia/riva-translate-4b-instruct-v2', 8192],
  ['poolside/laguna-xs-2.1', 262144],
  ['nvidia/nemotron-3-ultra-550b-a55b', 1048576],
  ['nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', 262144],
  ['nvidia/nemotron-3.5-super-vl-120b-a12b', 262144],
])

/** Rota NIM pronta: só declarar modelos; baseURL é a da NVIDIA. */
export function nimRoute(models: AdapterModelConfig[]): AdapterRouteConfig {
  return { displayName: 'NVIDIA NIM (rotação de chaves)', baseURL: NIM_BASE_URL, models }
}

function omittedImage(): BlockLike {
  return { type: 'text', text: '\n[Imagem indisponível após erro 422 do NIM. Não presuma seu conteúdo. Se precisar, peça uma descrição textual.]\n' }
}

function textOf(blocks: readonly BlockLike[]): string {
  return blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('')
}

/** Mensagens do dsh → Chat Completions (system/developer/user/assistant/tool). */
export function toWireMessages(options: GenerateOptionsLike, images: ReadonlyMap<BlockLike, string> = new Map()): Record<string, unknown>[] {
  const wire: Record<string, unknown>[] = []
  if (options.system) wire.push({ role: 'system', content: options.system })
  const pending: Record<string, unknown>[] = []
  const flush = () => {
    if (pending.length) wire.push({ role: 'user', content: pending.splice(0) })
  }
  for (const message of options.messages) {
    if (message.role !== 'tool') flush()
    if (message.content.some(b => b.type === 'image')) {
      const parts: Record<string, unknown>[] = []
      for (const block of message.content) {
        if (block.type === 'text' && block.text) parts.push({ type: 'text', text: block.text })
        if (block.type !== 'image') continue
        if (block.offloaded) {
          parts.push({ type: 'text', text: '[Imagem omitida pelo Harness por limite da requisição]' })
          continue
        }
        const url = images.get(block)
        if (!url) throw new AdapterError('Imagem sem anexo resolvido', 'INVALID_REQUEST')
        parts.push({ type: 'image_url', image_url: { url } })
      }
      if (message.role === 'user') {
        wire.push({ role: 'user', content: parts })
        continue
      }
      if (message.role !== 'tool') throw new AdapterError('Imagem em papel não suportado', 'INVALID_REQUEST')
      // A API aceita imagens no papel user. Agrupar depois de todos os resultados
      // mantém contíguos os pares tool_calls/tool, mesmo em chamadas paralelas.
      pending.push({ type: 'text', text: 'Imagens da ferramenta ' + (message.toolCallId ?? '') }, ...parts.filter(p => p.type === 'image_url'))
    }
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
  flush()
  return wire
}

export const REASONING_EFFORTS = [
  { id: 'off', name: 'Off' }, { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' },
] as const
function profile(route: AdapterRouteConfig | undefined, model: string) {
  return capabilities(route?.baseURL.replace(/\/+$/u, '') === NIM_BASE_URL, model)
}

export function toWireBody(options: GenerateOptionsLike, route: AdapterRouteConfig, images?: ReadonlyMap<BlockLike, string>): Record<string, unknown> {
  const cap = profile(route, options.model)
  const tools = cap.tools ? options.tools?.filter(t => !t.deferLoading) : undefined
  const model = route.models.find((m) => m.id === options.model)
  return {
    model: options.model,
    messages: toWireMessages(options, images),
    stream: true,
    stream_options: { include_usage: true },
    ...(tools?.length
      ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) }
      : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...((options.maxTokens ?? model?.maxTokens) !== undefined ? { max_tokens: options.maxTokens ?? model?.maxTokens } : {}),
    ...(options.stop?.length ? { stop: options.stop } : {}),
    ...reasoningParams(cap, options.reasoningEffort),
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
        usage?: WireUsage
        error?: { message?: string; code?: number; type?: string }
      }
      try { parsed = JSON.parse(data) } catch { continue }
      if (parsed.error?.message) {
        // A NVIDIA também pode sinalizar erro de parâmetros dentro de um SSE HTTP 200.
        const invalid = parsed.error.code === 400 || parsed.error.type === 'invalid_request_error'
        throw new AdapterError(parsed.error.message, invalid ? 'INVALID_REQUEST' : 'PROVIDER_ERROR', invalid ? 400 : parsed.error.code === 503 ? 503 : undefined)
      }
      if (parsed.usage) usage = { type: 'usage', usage: normalizeUsage(parsed.usage) }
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
  onCacheEvent?: (event: CacheEvent) => void
  onVisionEvent?: (event: VisionEvent) => void
  rotation: KeyRotation
  routes: Record<string, AdapterRouteConfig>
  resolveAttachments?: () => AttachmentStore | undefined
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
  private readonly reader = new VisionReader()
  private windows = new Map<string, number>()
  private refreshAfter = 0
  private refreshing: Promise<void> | undefined = undefined
  private readonly cards = new Map<string, { limit?: number; until: number; pending?: Promise<number | undefined> }>()
  private readonly reported = new Map<string, { limit: number; until: number }>()

  // Uma consulta pública por adaptador, compartilhada por modelos e contas.
  // Não envia cabeçalhos da rota, chaves ou dados da conversa.
  private async refreshWindows(): Promise<void> {
    try {
      const response = await (this.deps.fetchImpl ?? fetch)(NIM_BASE_URL + '/models', {
        signal: AbortSignal.timeout(2500), redirect: 'error',
      })
      if (!response.ok) throw new Error('Catálogo indisponível')
      const { data }: { data?: unknown } = await response.json()
      if (!Array.isArray(data)) throw new Error('Catálogo inválido')
      const next = new Map<string, number>()
      for (const entry of data) {
        const limit = entry?.context_window
        if (typeof entry?.id === 'string' && Number.isSafeInteger(limit) && limit > 0) {
          next.set(entry.id, limit)
        }
      }
      this.windows = next
      this.refreshAfter = Date.now() + 60 * 60_000
    } catch {
      // Mantém o último catálogo válido e evita uma consulta por mensagem.
      this.refreshAfter = Date.now() + 60_000
    }
  }

  private async readCard(id: string): Promise<number | undefined> {
    const slug = id === 'meta/llama-3.3-70b-instruct' ? 'meta/llama-3_3-70b-instruct' : id
    const response = await (this.deps.fetchImpl ?? fetch)('https://build.nvidia.com/' + slug + '.md', {
      signal: AbortSignal.timeout(2500), redirect: 'error',
    })
    if (!response.ok) return undefined
    const card = await response.text()
    // A seção de implantação pode conter exemplos locais com limites menores.
    const exact = /Context Length:\*\*\s+([0-9]+(?:,[0-9]{3})*) tokens\b/iu.exec(card)
    const limit = Number(exact?.[1].replaceAll(',', ''))
    if (Number.isSafeInteger(limit) && limit > 0) return limit
    if (id === 'nvidia/riva-translate-4b-instruct-v2' && /context length of 8K tokens/i.test(card)) return 8192
    return undefined
  }

  private async cardWindow(id: string): Promise<number | undefined> {
    if (!/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/iu.test(id)) return undefined
    const cached = this.cards.get(id)
    if (cached?.pending) return cached.pending
    if (cached && cached.until > Date.now()) return cached.limit
    const pending = this.readCard(id).catch(() => undefined).then(value => {
      const limit = value ?? cached?.limit
      this.cards.set(id, { limit, until: Date.now() + (value ? 3600000 : 60000) })
      return limit
    })
    this.cards.set(id, { ...cached, until: 0, pending })
    return pending
  }

  private async contextWindow(route: AdapterRouteConfig, model: AdapterModelConfig): Promise<number | undefined> {
    if (model.contextWindow !== undefined) return model.contextWindow
    if (route.baseURL.replace(/\/+$/u, '') !== NIM_BASE_URL) return undefined
    const reported = this.reported.get(model.id)
    if (reported && reported.until > Date.now()) return reported.limit
    if (Date.now() >= this.refreshAfter) {
      this.refreshing ??= this.refreshWindows().finally(() => { this.refreshing = undefined })
      await this.refreshing
    }
    return this.windows.get(model.id) ?? await this.cardWindow(model.id) ?? NIM_DEFAULTS.get(model.id) ?? 131072
  }

  constructor(deps: AdapterDeps) {
    for (const [route, config] of Object.entries(deps.routes)) {
      if (!/^https?:\/\//u.test(config.baseURL)) throw new Error(`llm-key-rotation: baseURL inválida na rota "${route}"`)
      if (config.vision) {
        const ids = config.vision.models
        if (!Array.isArray(ids) || !ids.length || ids.length > 4 || new Set(ids).size !== ids.length ||
            ids.some(id => !profile(config, id).vision || !config.models?.some(m => m.id === id))) {
          throw new Error('Visão auxiliar requer de 1 a 4 modelos visuais distintos da rota NIM')
        }
      }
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
    const resolved = await this.resolveModel(provider, model)
    signal?.throwIfAborted()
    return {
      model: resolved,
      stream: (options) => this.stream(options),
    }
  }

  private modelInfo(route: AdapterRouteConfig | undefined, id: string) {
    const info = describe(profile(route, id))
    if (!route?.vision) return info
    return { ...info, inputModalities: ['text', 'image'],
      description: (profile(route, id).vision ? 'Visão nativa. Reserva em caso de 503 via ' : 'Imagens por descrição auxiliar via ') + route.vision.models[0] +
        (profile(route, id).tools ? '' : '. Sem chamadas de ferramentas') }
  }

  async listModels(provider: string): Promise<{ provider: string; id: string; name: string; inputModalities: string[] }[]> {
    const route = this.deps.routes[provider]
    return (route?.models ?? []).map(m => {
      const { inputModalities, description } = this.modelInfo(route, m.id)
      return { provider, id: m.id, name: m.name ?? m.id, inputModalities, ...(description ? { description } : {}) }
    })
  }

  async resolveModel(provider: string, model: string): Promise<Record<string, unknown>> {
    const route = this.deps.routes[provider]
    const found = route?.models.find((m) => m.id === model)
    const contextWindow = found ? await this.contextWindow(route, found) : undefined
    return {
      provider, id: model, name: found?.name ?? model, ...this.modelInfo(route, model),
      ...(contextWindow ? { context: { contextWindow } } : {}),
      ...(found?.maxTokens ? { defaultMaxTokens: found.maxTokens } : {}),
    }
  }

  // Só hashes de ocorrências, nunca bytes ou texto. O prefixo distingue
  // conversas sem sessionId e mantém a identificação quando chegam novos turnos.
  private readonly omitted = new Set<string>()

  private prepareImages(options: GenerateOptionsLike) {
    const prefix = createHash('sha256').update(JSON.stringify([options.provider, options.model, options.sessionId]))
    const occurrences = new Map<BlockLike, string>()
    const messages = options.messages.map(message => {
      prefix.update(JSON.stringify([message.role, message.toolCallId]))
      const content = message.content.map(block => {
        prefix.update(JSON.stringify([block.type, block.text, block.id, block.attachment?.attachmentId]))
        if (block.type !== 'image' || block.offloaded) return block
        const key = prefix.copy().digest('hex')
        if (this.omitted.has(key)) return omittedImage()
        const copy = { ...block }
        occurrences.set(copy, key)
        return copy
      })
      return { ...message, content }
    })
    return { prepared: { ...options, messages }, occurrences }
  }

  private async requestImages(options: GenerateOptionsLike, route: AdapterRouteConfig) {
    const images = new Map<BlockLike, string>()
    const urls = new Map<string, string>()
    for (const { content } of options.messages) {
      for (const block of content) {
        if (block.type !== 'image' || block.offloaded) continue
        options.signal?.throwIfAborted()
        if (!route.vision && !profile(route, options.model).vision) {
          throw new AdapterError(options.model + ' não aceita imagens nesta rota. Escolha um modelo com visão.', 'INVALID_REQUEST')
        }
        const ref = block.attachment
        if (!ref?.attachmentId) throw new AdapterError('Referência de imagem ausente', 'INVALID_REQUEST')
        let url = urls.get(ref.attachmentId)
        if (!url) {
          const store = this.deps.resolveAttachments?.()
          if (!store?.readImageRequest) throw new AdapterError('Serviço de imagens do Harness indisponível', 'INVALID_REQUEST')
          const target = this.imageRequestTarget(options.provider, options.model, ref)
          const version = await store.readImageRequest(ref, target, options.signal)
          if (!version.data?.length || !/^image\/(png|jpeg|webp|gif)$/u.test(version.mediaType)) {
            throw new AdapterError('Formato de imagem inválido', 'INVALID_REQUEST')
          }
          url = 'data:' + version.mediaType + ';base64,' + Buffer.from(version.data).toString('base64')
          urls.set(ref.attachmentId, url)
        }
        images.set(block, url)
      }
    }
    return images
  }

  async *stream(options: GenerateOptionsLike): AsyncIterable<StreamChunkLike> {
    const route = this.deps.routes[options.provider]
    if (!route) throw new AdapterError(`rota "${options.provider}" não é deste adaptador`, 'NO_ADAPTER')
    const nim = route.baseURL.replace(/\/+$/u, '') === NIM_BASE_URL
    const { prepared, occurrences } = nim && options.messages.some(m => m.content.some(b => b.type === 'image'))
      ? this.prepareImages(options) : { prepared: options, occurrences: new Map<BlockLike, string>() }
    const images = await this.requestImages(prepared, route)
    options.signal?.throwIfAborted()
    if (!images.size || !route.vision) {
      yield* this.send(prepared, route, images, occurrences)
      return
    }

    const id = randomUUID().slice(0, 8)
    const report = (event: Omit<VisionEvent, 'id'>) => {
      if (route.vision?.diagnostics === false) return
      try {
        this.deps.onVisionEvent?.({ id, ...event })
      } catch {
        this.deps.logger?.warn?.('Martelo: não foi possível gravar visao.log')
      }
    }
    if (profile(route, options.model).vision) {
      let emitted = false
      let textOnly = false
      let started = Date.now()
      const nativeEvent = (result: { resultado: string; http?: number }) => report({
        etapa: textOnly ? 'texto' : 'nativa', modelo: options.model, ms: Date.now() - started, ...result,
      })
      try {
        for await (const chunk of this.send(prepared, route, images, occurrences, false, () => {
          nativeEvent({ resultado: 'entrada rejeitada pela triagem', http: 422 })
          textOnly = true
          started = Date.now()
        })) {
          emitted = true
          if (chunk.type === 'finish') nativeEvent({ resultado: textOnly ? 'resposta sem imagem' : 'resposta recebida' })
          yield chunk
        }
        return
      } catch (error) {
        nativeEvent(visionFailure(error))
        // Só trocar de estratégia antes de qualquer saída, inclusive chamadas de ferramentas.
        if (emitted || textOnly || !(error instanceof AdapterError) || error.status !== 503) throw error
        options.signal?.throwIfAborted()
        const wait = error.providerRetryAfterMs ?? 0
        if (wait > 10000) {
          if (route.vision.allowTextFallback === false) throw error
          this.reader.suspend(options.provider, wait)
        } else if (wait > 0) await pause(wait, undefined, { signal: options.signal })
      }
    }

    const descriptions = new Map<BlockLike, string>()
    const seen = new Map<string, VisionResult>()
    for (const [block, url] of images) {
      let result = seen.get(url)
      if (!result) {
        result = await this.reader.describe(options.provider, route.vision, url, async (model, signal) => {
          // Não copiar histórico, system, ferramentas ou parâmetros da conversa.
          const image = { type: 'image' }
          const isolated = {
            provider: options.provider, model, signal, maxTokens: 2048, reasoningEffort: 'off',
            messages: [{ role: 'user', content: [{ type: 'text', text: visionPrompt }, image] }],
          }
          let answer = ''
          for await (const chunk of this.send(isolated, route, new Map([[image, url]]), new Map(), true)) {
            if (chunk.type === 'text-delta') answer += chunk.text
          }
          return answer
        }, options.signal, report)
        seen.set(url, result)
        if (result.kind !== 'description') this.deps.logger?.warn?.('Visão auxiliar NIM: ' + result.text.trim())
      }
      const occurrence = occurrences.get(block)
      if (result.kind === 'rejected' && occurrence) this.rememberOmitted(occurrence)
      descriptions.set(block, result.text)
    }
    const messages = prepared.messages.map(message => ({
      ...message, content: message.content.map(block => descriptions.has(block)
        ? { type: 'text', text: descriptions.get(block) } : block),
    }))
    const started = Date.now()
    const final = { etapa: 'texto' as const, modelo: options.model }
    const count = [...seen.values()].filter(v => v.kind === 'description').length
    try {
      for await (const chunk of this.send({ ...prepared, messages }, route, new Map(), new Map())) {
        if (chunk.type === 'finish') report({ ...final, ms: Date.now() - started,
          resultado: 'descrições disponíveis ' + count + '/' + seen.size })
        yield chunk
      }
    } catch (error) {
      report({ ...final, ms: Date.now() - started, ...visionFailure(error) })
      throw error
    }
  }

  private rememberOmitted(key: string) {
    this.omitted.add(key)
    if (this.omitted.size > 512) this.omitted.delete(this.omitted.values().next().value!)
  }

  private async *send(options: GenerateOptionsLike, route: AdapterRouteConfig,
    images: Map<BlockLike, string>, occurrences: Map<BlockLike, string>, auxiliary = false, onTextRetry?: () => void): AsyncIterable<StreamChunkLike> {
    const fetchImpl = this.deps.fetchImpl ?? fetch
    const nim = route.baseURL.replace(/\/+$/u, '') === NIM_BASE_URL
    let body = JSON.stringify(toWireBody(options, route, images))
    let retryRef: string | undefined
    let recovery: string[] | undefined
    const maxAttempts = route.maxKeyAttempts ?? Number.POSITIVE_INFINITY
    let attempts = 0
    let lastError: AdapterError | undefined

    while (retryRef || attempts < maxAttempts) {
      options.signal?.throwIfAborted()
      if (!retryRef) attempts += 1
      const ref: string = retryRef ?? await this.deps.rotation.acquireAsync(options.provider, auxiliary ? 'background' : 'main')
      retryRef = undefined
      const secret = await this.deps.resolveCredential(ref)
      options.signal?.throwIfAborted()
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
        if (nim && response.status === 422 && /input rejected by content safety screening/iu.test(text)) {
          if (auxiliary || (occurrences.size && route.vision?.allowTextFallback === false)) throw new AdapterError('NIM: input rejected by content safety screening', 'INVALID_REQUEST', 422)
          if (!recovery && occurrences.size) {
            options.signal?.throwIfAborted()
            if (!this.deps.rotation.reserveRetry(options.provider, ref)) {
              throw new AdapterError('NIM 422 com imagem. Sem vaga na mesma conta para repetir sem imagens. Tente novamente mais tarde.', 'INVALID_REQUEST', 422)
            }
            // Reconstruir a partir dos blocos mantém o vínculo tool_call_id,
            // inclusive em ferramentas paralelas. Nenhuma ferramenta é reexecutada.
            const messages = options.messages.map(message => ({
              ...message, content: message.content.map(block => occurrences.has(block) ? omittedImage() : block),
            }))
            onTextRetry?.()
            recovery = [...occurrences.values()]
            body = JSON.stringify(toWireBody({ ...options, messages }, route))
            retryRef = ref
            this.deps.logger?.warn?.('NIM 422: repetindo uma vez sem imagens. Anexos preservados.', recovery.length)
            continue
          }
          throw new AdapterError('NIM 422: a triagem rejeitou a entrada sem imagens. Revise o contexto da conversa.', 'INVALID_REQUEST', 422)
        }
        // Alguns modelos só informam o limite efetivo ao recusar um contexto longo.
        // Não repetir a chamada nem confundir tokens solicitados com a capacidade.
        if (response.status === 400 && route.baseURL.replace(/\/+$/u, '') === NIM_BASE_URL
          && route.models.some(m => m.id === options.model && m.contextWindow === undefined)) {
          const match = /maximum context length is (\d+) tokens\b/iu.exec(text)
          const limit = Number(match?.[1])
          if (Number.isSafeInteger(limit) && limit > 0) {
            this.reported.set(options.model, { limit, until: Date.now() + 60 * 60_000 })
          }
        }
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
      let measured: TokenUsage | undefined
      let tokens = 0
      try {
        for await (const chunk of parseSseStream(response.body as AsyncIterable<Uint8Array>, options.signal)) {
          if (chunk.type === 'usage') {
            measured = chunk.usage
            tokens = measured.totalTokens ?? measured.inputTokens + measured.outputTokens
              + (measured.cacheReadTokens ?? 0) + (measured.cacheWriteTokens ?? 0)
          }
          if (chunk.type === 'finish' && nim && route.cacheDiagnostics !== false) {
            try {
              this.deps.onCacheEvent?.(cacheEvent(options.model, auxiliary, measured))
            } catch {
              this.deps.logger?.warn?.('Martelo: não foi possível gravar cache.log')
            }
          }
          if (chunk.type === 'finish' && recovery) {
            for (const key of recovery) this.rememberOmitted(key)
          }
          yield chunk
        }
      } catch (error) {
        if (error instanceof AdapterError && error.code === 'ABORTED') throw error
        this.deps.rotation.recordFailure(options.provider, ref, error instanceof AdapterError ? error.code : 'PROVIDER_ERROR')
        throw error
      }
      this.deps.rotation.recordSuccess(options.provider, ref, tokens)
      return
    }
    throw lastError ?? new AdapterError(`sem chave disponível para "${options.provider}"`, 'RATE_LIMIT')
  }
}
