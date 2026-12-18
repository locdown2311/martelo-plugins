export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  totalTokens?: number
  reasoningTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

export interface WireUsage {
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number; cache_creation_tokens?: number; cache_write_tokens?: number }
  completion_tokens_details?: { reasoning_tokens?: number }
  prompt_cache_hit_tokens?: number
  prompt_cache_miss_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  input_tokens?: number
  output_tokens?: number
}

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

// Chat Completions inclui o cache em prompt_tokens. O DSH soma as três
// parcelas. Ausência de uma métrica não significa que houve zero acertos.
export function normalizeUsage(raw: WireUsage): TokenUsage {
  const details = raw.prompt_tokens_details
  let read = count(details?.cached_tokens) ?? count(raw.prompt_cache_hit_tokens) ?? count(raw.cache_read_input_tokens)
  let write = count(details?.cache_creation_tokens) ?? count(details?.cache_write_tokens) ?? count(raw.cache_creation_input_tokens)
  const output = count(raw.completion_tokens) ?? count(raw.output_tokens)
  const total = count(raw.total_tokens)
  const reasoning = count(raw.completion_tokens_details?.reasoning_tokens)
  const miss = count(raw.prompt_cache_miss_tokens)
  const input = count(raw.input_tokens)
  let prompt = count(raw.prompt_tokens)
  if (prompt === undefined && total !== undefined && output !== undefined) prompt = count(total - output)
  if (prompt === undefined && read !== undefined && miss !== undefined) prompt = count(read + miss)
  if (prompt === undefined && input !== undefined) {
    // No formato com input_tokens, leitura e criação vêm separadas.
    prompt = count(input + (read ?? 0) + (write ?? 0))
  }
  if (prompt === undefined || (read ?? 0) + (write ?? 0) > prompt ||
      (total !== undefined && output !== undefined && total !== prompt + output)) {
    read = undefined
    write = undefined
  }
  const computed = prompt !== undefined && output !== undefined ? count(prompt + output) : undefined
  const exact = total ?? computed
  return {
    inputTokens: (prompt ?? 0) - (read ?? 0) - (write ?? 0),
    outputTokens: output ?? 0,
    ...(exact !== undefined ? { totalTokens: exact } : {}),
    ...(read !== undefined ? { cacheReadTokens: read } : {}),
    ...(write !== undefined ? { cacheWriteTokens: write } : {}),
    ...(reasoning !== undefined && output !== undefined && reasoning <= output ? { reasoningTokens: reasoning } : {}),
  }
}

export interface CacheEvent {
  modelo: string
  etapa: 'principal' | 'auxiliar'
  entrada: number | null
  leitura: number | null
  gravacao: number | null
  acertosPercentual: number | null
}

export function cacheEvent(modelo: string, auxiliary: boolean, usage?: TokenUsage): CacheEvent {
  const leitura = usage?.cacheReadTokens ?? null
  const gravacao = usage?.cacheWriteTokens ?? null
  const entrada = usage ? usage.inputTokens + (leitura ?? 0) + (gravacao ?? 0) : null
  return {
    modelo, etapa: auxiliary ? 'auxiliar' : 'principal', entrada, leitura, gravacao,
    acertosPercentual: entrada && leitura !== null ? Math.round(leitura / entrada * 10000) / 100 : null,
  }
}
