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

import { InternalBrowser, validateConfig } from './core.js'
                                              
import { startPanelServer } from './panel.js'
                                                          

export * from './core.js'
export * from './panel.js'

export const name = 'martelo-browser-interno'
export const inject = ['browserUse', 'tools']

                                                                      

                          
              
                     
                                     
                                                                        
           
                                   
                                                                                           
   
                                                                          
 

const jsonOutput                           = {
  schema: { type: 'object' },
  render: (_args, value) => [{
    type: 'text',
    text: JSON.stringify(
      typeof value.pngBase64 === 'string'
        ? { ...value, pngBase64: `[PNG base64, ${value.pngBase64.length} caracteres]` }
        : value,
    ),
  }],
}

                         
                                                             
                                                    
                                                                         
                                                    
                                          
                                             
                        
 

const sessionParam = {
  session: { type: 'string', description: 'Chave da aba/sessão (uma por conversa). Padrão: default.' },
}

export function tools(browser                 )                   {
  const key = (args                         ) => String(args['session'] ?? 'default')
  const defs                                   = [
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
  return defs.map((def) => ({ ...def, output: jsonOutput }))
}

/** Registra o provedor na costura `ctx.browserUse` e as ferramentas `browser_*`. */
export function apply(ctx               , config         = {})                  {
  validateConfig(config)
  const browser = new InternalBrowser(config)
  const release = ctx.browserUse.register('martelo-browser-interno')
  for (const tool of tools(browser)) ctx.tools.register(tool)
  const releaseInterno = ctx.provide ? ctx.provide('marteloBrowserInterno', browser) : undefined
  if (!ctx.provide) ctx.marteloBrowserInterno = browser
  // Painel sobe async: provide já, valor via ctx.set quando subir.
  const releasePanel = ctx.provide ? ctx.provide('marteloBrowserPanel', undefined) : undefined
  let panel                         
  if (config.panel !== false) {
    void startPanelServer(browser, config).then((handle) => {
      panel = handle
      if (ctx.set) ctx.set('marteloBrowserPanel', handle); else ctx.marteloBrowserPanel = handle
      ctx.logger?.info?.(`browser-interno: painel em http://127.0.0.1:${handle.port} (token no ctx.marteloBrowserPanel)`)
    }).catch((error) => ctx.logger?.info?.(`browser-interno: painel não subiu: ${(error         ).message}`))
  }
  // effect(fn): fn é o setup e o retorno é o dispose. Passar o cleanup
  // direto executaria o fechamento na montagem.
  ctx.effect(() => async () => {
    await panel?.close()
    await browser.close()
    await release()
    releaseInterno?.(); releasePanel?.()
  }, 'martelo-browser-interno: dispose')
  return browser
}

// Sem `export default`: o Loader descartaria name/inject (postmortem 0001).
