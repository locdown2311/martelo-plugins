/**
 * Plugin Cordis do navegador interno para o DeepSeek Harness.
 *
 * Encaixe: registra-se na costura oficial `ctx.browserUse` (registro
 * exclusivo de provedor, `packages/browser-use` do dsh) e expõe ferramentas
 * `browser_*` ao modelo via `ctx.tools.register`, no espírito do painel
 * Navegador do llama-studio: cada conversa tem sua aba, o perfil é
 * persistente e o agente pilota um Chromium/Edge próprio via CDP.
 *
 * Horizonte (não fingir pronto): o painel visual ao vivo (screencast +
 * "assumir o mouse") ainda não existe nesta versão — ver README.
 * @module @martelo/dsh-browser-interno
 */

import { InternalBrowser, validateConfig } from './core.ts'
import type { BrowserConfig } from './core.ts'

export * from './core.ts'

export const name = 'martelo-browser-interno'
export const inject = ['browserUse', 'tools']

export type Config = BrowserConfig

interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute(args: Record<string, unknown>): Promise<unknown>
}

interface PluginContext {
  browserUse: { register(name: string): () => Promise<void> }
  tools: { register(tool: ToolDefinition): unknown }
  effect(fn: () => (() => void) | Promise<void>, label?: string): unknown
  logger?: { info(...args: unknown[]): void }
  [key: string]: unknown
}

const sessionParam = {
  session: { type: 'string', description: 'Chave da aba/sessão (uma por conversa). Padrão: default.' },
}

export function tools(browser: InternalBrowser): ToolDefinition[] {
  const key = (args: Record<string, unknown>) => String(args['session'] ?? 'default')
  return [
    {
      name: 'browser_navigate',
      description: 'Abre uma URL http(s) na aba do navegador interno da sessão.',
      parameters: { type: 'object', properties: { url: { type: 'string' }, ...sessionParam }, required: ['url'] },
      async execute(args) {
        const page = await browser.page(key(args))
        await page.navigate(String(args['url']))
        return { ok: true, url: String(args['url']) }
      },
    },
    {
      name: 'browser_snapshot',
      description: 'Lê a página atual: URL, título, texto visível e links.',
      parameters: { type: 'object', properties: { ...sessionParam } },
      async execute(args) {
        return (await browser.page(key(args))).snapshot()
      },
    },
    {
      name: 'browser_click',
      description: 'Clica num elemento por seletor CSS ou texto visível.',
      parameters: { type: 'object', properties: { target: { type: 'string' }, ...sessionParam }, required: ['target'] },
      async execute(args) {
        return { clicked: await (await browser.page(key(args))).click(String(args['target'])) }
      },
    },
    {
      name: 'browser_type',
      description: 'Digita texto num campo identificado por seletor CSS.',
      parameters: {
        type: 'object',
        properties: { selector: { type: 'string' }, text: { type: 'string' }, ...sessionParam },
        required: ['selector', 'text'],
      },
      async execute(args) {
        return { typed: await (await browser.page(key(args))).type(String(args['selector']), String(args['text'])) }
      },
    },
    {
      name: 'browser_screenshot',
      description: 'Captura a página atual como PNG (base64).',
      parameters: { type: 'object', properties: { ...sessionParam } },
      async execute(args) {
        return { pngBase64: await (await browser.page(key(args))).screenshot() }
      },
    },
    {
      name: 'browser_close',
      description: 'Fecha a aba da sessão (o perfil persistente continua).',
      parameters: { type: 'object', properties: { ...sessionParam } },
      async execute(args) {
        await browser.closePage(key(args))
        return { ok: true }
      },
    },
  ]
}

/** Registra o provedor na costura `ctx.browserUse` e as ferramentas `browser_*`. */
export function apply(ctx: PluginContext, config: Config = {}): InternalBrowser {
  validateConfig(config)
  const browser = new InternalBrowser(config)
  const release = ctx.browserUse.register('martelo-browser-interno')
  for (const tool of tools(browser)) ctx.tools.register(tool)
  ctx.marteloBrowserInterno = browser
  ctx.effect(async () => {
    await browser.close()
    await release()
  }, 'martelo-browser-interno: dispose')
  return browser
}

export default apply
