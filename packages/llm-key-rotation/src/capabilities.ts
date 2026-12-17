/** Contratos do NVIDIA Build. Capacidades de entrada, ferramentas e parâmetros
 * de raciocínio variam mesmo entre variantes da mesma família. */
export interface Capabilities {
  vision: boolean
  tools: boolean
  mode: 'toggle' | 'effort' | 'template' | 'default' | 'legacy'
  levels?: string[]
  defaultEffort?: string
}

const toggle = (vision: boolean): Capabilities => ({
  vision, tools: true, mode: 'toggle', levels: ['off', 'medium'], defaultEffort: 'medium',
})
const inkling: Capabilities = {
  vision: true, tools: true, mode: 'effort',
  levels: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high',
}
const textOnly: Capabilities = { vision: false, tools: false, mode: 'default' }
const models = new Map<string, Capabilities>([
  ['qwen/qwen4-35b-a3b', toggle(true)],
  ['thinkingmachines/inkling-2-mini', inkling],
  ['thinkingmachines/inkling-2-small', inkling],
  ['meta/llama-3.3-70b-instruct', { vision: false, tools: true, mode: 'default' }],
  ['nvidia/nemotron-3.5-decision-8b', textOnly],
  ['nvidia/riva-translate-4b-instruct-v2', textOnly],
  ['nvidia/nemotron-3.5-lightning-30b-a3b', toggle(false)],
  ['nvidia/nemotron-3.5-bolt-e4b', toggle(false)],
  ['poolside/laguna-xs-2.1', toggle(false)],
  ['nvidia/nemotron-3-nano-omni-30b-a3b-reasoning', toggle(true)],
  ['nvidia/nemotron-3-ultra-550b-a55b', {
    vision: false, tools: true, mode: 'effort', levels: ['off', 'medium', 'high'], defaultEffort: 'high',
  }],
  ['nvidia/nemotron-3.5-super-vl-120b-a12b', {
    vision: true, tools: true, mode: 'effort', levels: ['off', 'low', 'high'], defaultEffort: 'high',
  }],
  ['stepfun-ai/step-5-preview', { vision: true, tools: true, mode: 'default' }],
  ['moonshotai/kimi-k3.1-pro', { vision: true, tools: true, mode: 'default' }],
  ['z-ai/glm-5-3-flash', {
    vision: true, tools: true, mode: 'effort', levels: ['low', 'high', 'max'], defaultEffort: 'max',
  }],
  ['minimaxai/minimax-m3.1-flash', {
    vision: true, tools: true, mode: 'template', levels: ['low', 'medium', 'high', 'xhigh', 'max'],
  }],
])

export function capabilities(nim: boolean, id: string): Capabilities {
  if (nim) return models.get(id) ?? { vision: false, tools: true, mode: 'default' }
  return { vision: false, tools: true, mode: 'legacy', levels: ['off', 'low', 'medium', 'high'], defaultEffort: 'medium' }
}

export function describe(cap: Capabilities) {
  const efforts = cap.levels?.map(id => ({
    id, name: cap.mode === 'toggle' && id === 'medium' ? 'On' : id[0].toUpperCase() + id.slice(1),
  }))
  return {
    inputModalities: cap.vision ? ['text', 'image'] : ['text'],
    ...(!cap.tools ? { description: 'Somente texto, sem chamadas de ferramentas' } : {}),
    ...(efforts ? { reasoning: { efforts, ...(cap.defaultEffort ? { defaultEffort: cap.defaultEffort } : {}) } } : {}),
  }
}

export function reasoningParams(cap: Capabilities, effort?: string): Record<string, unknown> {
  if (!effort || cap.mode === 'default') return {}
  if (cap.mode === 'toggle') return { chat_template_kwargs: { enable_thinking: effort !== 'off' } }
  if (cap.mode === 'legacy') return {
    ...(effort !== 'off' ? { reasoning_effort: effort } : {}),
    chat_template_kwargs: { enable_thinking: effort !== 'off' },
  }
  if (!cap.levels?.includes(effort)) return {}
  if (cap.mode === 'template') return { chat_template_kwargs: { reasoning_effort: effort } }
  return { reasoning_effort: effort === 'off' ? 'none' : effort }
}
