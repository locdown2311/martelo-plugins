/**
 * Plugin Cordis do navegador interno para o DeepSeek Harness.
 *
 * Encaixe: registra-se na costura oficial `ctx.browserUse` (registro
 * exclusivo de provedor, `packages/browser-use` do dsh) e expõe ferramentas
 * `browser_*` ao modelo via `ctx.tools.register`, no espírito do painel
 * Navegador do llama-studio: cada conversa tem sua aba, o perfil é
 * persistente e o agente pilota um Chromium/Edge próprio via CDP.
 *
 * Painel ao vivo: sobe o canal local (src/panel.ts) com screencast,
 * estado e input; o componente React em src/client/ registra a aba
 * "Navegador" no slot conversation.view, no padrão client-ui do dsh.
 * @module @martelo/dsh-browser-interno
 */

import { InternalBrowser, validateConfig } from './core.ts'
import type { BrowserConfig } from './core.ts'
import { createPanelHandler, startPanelServer } from './panel.ts'
import type { PanelConfig, PanelHandle } from './panel.ts'

export * from './core.ts'
export * from './panel.ts'

export const name = 'martelo-browser-interno'
export const inject = ['browserUse', 'tools']

export type Config = BrowserConfig & PanelConfig & { panel?: boolean }

type Execution = { signal?: AbortSignal; agent?: { session?: { id?: string } } }

interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  /** Obrigatório no dsh: sem output, tools.register lança TypeError. */
  output: {
    schema: Record<string, unknown>
    render(args: unknown, value: Record<string, unknown>): { type: 'text'; text: string }[]
  }
  execute(args: Record<string, unknown>, exec?: Execution): Promise<Record<string, unknown>>
}

const jsonOutput: ToolDefinition['output'] = {
  schema: { type: 'object' },
  render: (_args, value) => [{
    type: 'text',
    text: JSON.stringify(value),
  }],
}

interface PluginContext {
  browserUse: { register(name: string): () => Promise<void> }
  tools: { register(tool: ToolDefinition): unknown }
  effect(fn: () => (() => void) | Promise<void>, label?: string): unknown
  on?(event: string, listener: (payload: { sessionId?: string }) => Promise<void>): unknown
  provide?(name: string, value: unknown): () => void
  set?(name: string, value: unknown): void
  logger?: { info(...args: unknown[]): void }
  [key: string]: unknown
}

const sessionParam = {
  session: { type: 'string', description: 'A conversa ativa define a aba automaticamente. Usado apenas fora do agente.' },
}

export function tools(browser: InternalBrowser): ToolDefinition[] {
  const key = (args: Record<string, unknown>) => String(args['session'] ?? 'default')
  const defs: Omit<ToolDefinition, 'output'>[] = [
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
      description: 'Lê URL, título, texto, links, controles e posição da rolagem. Prefira esta leitura textual quando não precisar de detalhes visuais. Confira diálogos antes de clicar.',
      parameters: { type: 'object', properties: { ...sessionParam } },
      async execute(args) {
        return (await browser.page(key(args))).snapshot()
      },
    },
    {
      name: 'browser_click',
      description: 'Move o cursor e clica no alvo visível por CSS, nome ou texto. Confira o efeito com browser_snapshot.',
      parameters: { type: 'object', properties: { target: { type: 'string' }, ...sessionParam }, required: ['target'] },
      async execute(args, exec) {
        const session = key(args)
        const page = await browser.page(session)
        const clicked = await page.point(String(args.target), true, () => !browser.manual.has(session) && !exec?.signal?.aborted)
        return clicked ? { clicked } : { clicked, overlayText: await page.obstruction() ?? '', reason: 'Alvo ausente, coberto ou instável. Confira browser_snapshot ou use browser_scroll.' }
      },
    },
    {
      name: 'browser_hover',
      description: 'Move o cursor até um alvo visível por CSS ou texto para abrir menus sem clicar.',
      parameters: { type: 'object', properties: { target: { type: 'string' }, ...sessionParam }, required: ['target'] },
      async execute(args, exec) {
        const session = key(args)
        const page = await browser.page(session)
        return { hovered: await page.point(String(args.target), false, () => !browser.manual.has(session) && !exec?.signal?.aborted) }
      },
    },
    {
      name: 'browser_scroll',
      description: 'Rola a aba em pixels (deltaY positivo desce, negativo sobe). Retorna posição e altura para prints por seção.',
      parameters: { type: 'object', properties: { deltaY: { type: 'number' }, ...sessionParam }, required: ['deltaY'] },
      async execute(args) { return (await browser.page(key(args))).scroll(Number(args.deltaY)) },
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
      description: 'Salva PNG da área visível da aba ou página inteira (fullPage) e retorna o caminho local. Use com browser_scroll para seções.',
      parameters: { type: 'object', properties: { fullPage: { type: 'boolean' }, ...sessionParam } },
      async execute(args) { return browser.capture(key(args), args.fullPage === true) },
    },
    {
      name: 'browser_record',
      description: 'Grava a aba atual em WebM sem áudio quando solicitado. Use start, status e stop. Retorna o caminho local. Máximo de 10 minutos.',
      parameters: { type: 'object', properties: { action: { type: 'string', enum: ['start', 'status', 'stop'] }, ...sessionParam }, required: ['action'] },
      async execute(args) { return browser.record(key(args), String(args.action), true) },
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
  return defs.map((def) => ({
    ...def,
    output: jsonOutput,
    async execute(args: Record<string, unknown>, exec?: Execution) {
      if (exec?.signal?.aborted) throw new Error(`${def.name}: cancelado`)
      const session = exec?.agent?.session?.id ?? key(args)
      if (browser.manual?.has(session)) throw new Error('Controle manual ativo. Aguarde o usuário devolver a aba ao agente.')
      const run = () => def.execute({ ...args, session }, exec)
      return browser.during ? browser.during(session, run) : run()
    },
  }))
}

/** Registra o provedor na costura `ctx.browserUse` e as ferramentas `browser_*`. */
export function apply(ctx: PluginContext, config: Config = {}): InternalBrowser {
  validateConfig(config)
  const browser = new InternalBrowser(config)
  const release = ctx.browserUse.register('martelo-browser-interno')
  // Alguns hosts só arquivam. Fechar ao receber exclusão definitiva,
  // nunca ao alternar a conversa ou desmontar o painel.
  for (const event of ['workspace/session-deleted', 'session-manager/session-deleted']) {
    ctx.on?.(event, async payload => {
      if (typeof payload?.sessionId === 'string') await browser.closePage(payload.sessionId)
    })
  }
  for (const tool of tools(browser)) {
    try { ctx.tools.register(tool) } catch (error) {
      ctx.logger?.info?.(`browser-interno: ferramenta ${tool.name} não registrada (${(error as Error).message})`)
    }
  }
  const releaseInterno = ctx.provide ? ctx.provide('marteloBrowserInterno', browser) : undefined
  if (!ctx.provide) ctx.marteloBrowserInterno = browser
  // Painel sobe async: provide já, valor via ctx.set quando subir.
  const releasePanel = ctx.provide ? ctx.provide('marteloBrowserPanel', undefined) : undefined
  let panel: PanelHandle | undefined
  let releaseRoute: (() => void) | undefined
  if (config.panel !== false) {
    // Caminho oficial: rota prefixo no webServer do dsh (mesma origem da GUI,
    // auth 'required' do próprio dsh) — sem porta fixa, sem token publicado,
    // sem CORS. Client chama /martelo-panel/* relativo.
    // O registro vai dentro de ctx.inject(['webServer'], ...) — padrão do
    // client-connection oficial — porque webServer NÃO está no nosso inject:
    // ler ctx.get('webServer') uma vez na montagem é corrida (se a fibra do
    // webServer ainda não ativou, volta undefined, caíamos no standalone e a
    // rota /martelo-panel nunca existia: "canal desconectado" na aba).
    // ctx.inject espera o serviço e re-executa se ele reiniciar.
    type WebServer = { register(route: Record<string, unknown>): () => void }
    const mountRoute = (webServer: WebServer) => {
      try {
        const handler = createPanelHandler(browser, { ...config, requireToken: false })
        releaseRoute = webServer.register({ kind: 'prefix', path: '/martelo-panel', auth: 'required', handler: handler.handler })
        panel = { port: 0, token: '', close: handler.close }
        if (ctx.set) ctx.set('marteloBrowserPanel', panel); else ctx.marteloBrowserPanel = panel
        ctx.logger?.info?.('browser-interno: painel na rota /martelo-panel do webServer')
      } catch (error) {
        ctx.logger?.info?.(`browser-interno: rota do painel não registrada (${(error as Error).message})`)
      }
    }
    const inject = (ctx as { inject?: (deps: string[], cb: (c: { webServer: WebServer }) => void) => unknown }).inject
    if (typeof inject === 'function') {
      inject.call(ctx, ['webServer'], (webCtx) => mountRoute(webCtx.webServer))
    } else if ((ctx as { get?: (n: string) => unknown }).get?.('webServer')) {
      mountRoute((ctx as { get: (n: string) => WebServer }).get('webServer'))
    } else {
      // Sem webServer (headless): standalone efêmero com token gerado; a aba
      // mostra erro de conexão em vez de fingir — descoberta exige webServer.
      void startPanelServer(browser, config).then((handle) => {
        panel = handle
        if (ctx.set) ctx.set('marteloBrowserPanel', handle); else ctx.marteloBrowserPanel = handle
        ctx.logger?.info?.(`browser-interno: painel standalone em http://127.0.0.1:${handle.port} (token em ctx.marteloBrowserPanel)`)
      }).catch((error) => ctx.logger?.info?.(`browser-interno: painel não subiu: ${(error as Error).message}`))
    }
  }
  // effect(fn): fn é o setup e o retorno é o dispose. Passar o cleanup
  // direto executaria o fechamento na montagem.
  ctx.effect(() => async () => {
    releaseRoute?.()
    await panel?.close()
    await browser.close()
    await release()
    releaseInterno?.(); releasePanel?.()
  }, 'martelo-browser-interno: dispose')
  return browser
}

// Sem `export default`: o Loader descartaria name/inject (postmortem 0001).
