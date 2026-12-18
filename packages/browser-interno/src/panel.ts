/**
 * Canal do painel ao vivo entre o host do dsh e o componente client-ui.
 *
 * O dsh consome plugins de tela como pacotes client (React, slots) e o host
 * expõe serviços ao client; para frames de screencast (fluxo contínuo) este
 * plugin serve um canal local próprio, no espírito dos provedores
 * experimentais: HTTP em 127.0.0.1 com token por instalação —
 *   GET  /panel/state?session=   → { url, title, viewport, running }
 *   GET  /panel/frames?session=  → SSE com frames JPEG (data:) + estado
 *   POST /panel/navigate         → { session, url }
 *   POST /panel/input            → { session, kind: 'mouse'|'key'|'wheel', ... }
 * O componente React (src/client/) consome exatamente isso. Token vai no
 * header `x-martelo-panel-token` (ou `?token=` no SSE, que não manda header);
 * sem token, 401. Só loopback: nunca escuta fora da máquina.
 */

import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { InternalBrowser, ScreencastFrame } from './core.ts'
import { LivePreviews } from './preview.ts'
import { modifiersOf } from './core.ts'

export interface PanelConfig {
  /** Porta do canal local; 0 = efêmera (padrão). */
  panelPort?: number
  /** Token do canal; ausente = gerar um e expor em `panel.token`. */
  panelToken?: string
  /** Qualidade JPEG do screencast (padrão 70). */
  screencastQuality?: number
}

export interface PanelHandle {
  port: number
  token: string
  close(): Promise<void>
}

function authorized(req: IncomingMessage, url: URL, token: string): boolean {
  const given = String(req.headers['x-martelo-panel-token'] ?? url.searchParams.get('token') ?? '')
  const a = Buffer.from(given)
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

// CORS só para origem loopback (a GUI do dsh); nunca '*': com token fixo
// publicado isso deixava qualquer site POSTar input. Na rota do webServer
// (mesma origem) nem CORS é necessário.
function corsOrigin(req: IncomingMessage): string | undefined {
  const origin = req.headers.origin
  return origin && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin) ? origin : undefined
}
function json(req: IncomingMessage, res: ServerResponse, status: number, value: unknown): void {
  const origin = corsOrigin(req)
  res.writeHead(status, { 'content-type': 'application/json', ...(origin ? { 'access-control-allow-origin': origin, vary: 'origin' } : {}) })
  res.end(JSON.stringify(value))
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = ''
  for await (const chunk of req) raw += chunk
  return raw ? JSON.parse(raw) as Record<string, unknown> : {}
}

export interface PanelHandler {
  handler(req: IncomingMessage, res: ServerResponse): Promise<void>
  token: string
  close(): Promise<void>
}

/** Handler do painel, para montar na rota do webServer do dsh (mesma origem,
 * auth do próprio dsh, sem porta/token próprios) ou em servidor standalone. */
export function createPanelHandler(browser: InternalBrowser, config: PanelConfig & { requireToken?: boolean } = {}): PanelHandler {
  const token = config.panelToken ?? randomBytes(24).toString('hex')
  const live = new LivePreviews()
  const stops = new Set<() => Promise<void>>()
  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    // Client chama /martelo-panel/panel/state (base + /panel/*); standalone
    // chama /panel/state. Normaliza os dois para /panel/* — a versão anterior
    // gerava /panel/panel/state e toda rota caía em 404 "rota desconhecida".
    if (url.pathname.startsWith('/martelo-panel/')) {
      const rest = url.pathname.slice('/martelo-panel'.length)
      url.pathname = rest.startsWith('/panel/') ? rest : '/panel' + rest
    }
    if (req.method === 'OPTIONS') {
      const origin = corsOrigin(req)
      if (!origin) { res.writeHead(403); res.end(); return }
      res.writeHead(204, {
        'access-control-allow-origin': origin,
        'access-control-allow-headers': 'content-type, x-martelo-panel-token',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
      })
      res.end()
      return
    }
    if (config.requireToken !== false && !authorized(req, url, token)) return json(req, res, 401, { error: 'token inválido' })
    try {
      const session = String(url.searchParams.get('session') ?? 'default')
      if (req.method === 'POST' && url.pathname === '/panel/close') {
        const body = await readBody(req)
        await browser.closePage(String(body.session ?? 'default'))
        return json(req, res, 200, { running: false, manual: false })
      }
      if (req.method === 'POST' && url.pathname === '/panel/control') {
        const body = await readBody(req)
        const key = String(body.session ?? 'default')
        if (body.manual === true) {
          browser.manual.add(key)
          if (browser.recording(key)?.recording) await browser.record(key, 'stop')
        }
        else if (body.manual === false) browser.manual.delete(key)
        else return json(req, res, 400, { error: 'Controle inválido' })
        browser.touch(key)
        return json(req, res, 200, { manual: browser.manual.has(key) })
      }
      if (req.method === 'POST' && (url.pathname === '/panel/capture' || url.pathname === '/panel/record')) {
        const body = await readBody(req)
        const key = String(body.session ?? 'default')
        const result = url.pathname === '/panel/capture'
          ? await browser.capture(key, body.fullPage === true)
          : await browser.record(key, String(body.action))
        return json(req, res, 200, result)
      }
      if (req.method === 'POST' && url.pathname === '/panel/history') {
        const body = await readBody(req)
        const page = await browser.page(String(body.session ?? 'default'))
        await page.history(String(body.action))
        return json(req, res, 200, { ok: true })
      }
      const inactive = { running: false, manual: false, url: '', title: '', viewport: { width: 1280, height: 800 } }
      // Resposta finita para o protocolo do Desktop e fallback sem EventSource.
      if (req.method === 'GET' && url.pathname === '/panel/preview') {
        const page = browser.peek(session)
        res.setHeader('cache-control', 'no-store')
        if (!page) return json(req, res, 200, inactive)
        if (url.searchParams.has('after')) {
          const next = await live.next(page, Number(url.searchParams.get('after')), config.screencastQuality)
          if (browser.peek(session) !== page) return json(req, res, 200, inactive)
          return json(req, res, 200, {
            ...next, running: true, cursor: page.cursor, media: browser.recording(session), manual: browser.manual.has(session),
          })
        }
        const state = await page.state()
        const data = await page.screenshot('jpeg')
        return json(req, res, 200, {
          ...state, cursor: page.cursor, media: browser.recording(session), manual: browser.manual.has(session), running: true,
          frame: { data, metadata: { deviceWidth: state.viewport.width, deviceHeight: state.viewport.height } },
        })
      }
      if (req.method === 'GET' && url.pathname === '/panel/state') {
        const page = browser.peek(session)
        if (!page) return json(req, res, 200, inactive)
        const state = await page.state()
        return json(req, res, 200, { running: true, ...state })
      }
      if (req.method === 'GET' && url.pathname === '/panel/frames') {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
          ...(corsOrigin(req) ? { 'access-control-allow-origin': corsOrigin(req) } : {}),
        })
        res.flushHeaders?.()
        const send = (event: string, value: unknown) => {
          if (!res.writableEnded && !(event === 'frame' && res.writableNeedDrain)) res.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`)
        }
        const page = browser.peek(session)
        if (!page) {
          send('state', inactive)
          res.end()
          return
        }
        let state
        try {
          state = await page.state()
        } catch (error) {
          send('panel-error', { error: (error as Error).message })
          res.end()
          return
        }
        send('state', { running: true, ...state, cursor: page.cursor, media: browser.recording?.(session), manual: browser.manual?.has(session) ?? false })
        // about:blank estático não gera frame de screencast: manda um
        // screenshot inicial para a aba nunca ficar em "Abrindo a aba…".
        try {
          const shot = await page.screenshot('jpeg')
          send('frame', { data: shot, metadata: { deviceWidth: state.viewport.width, deviceHeight: state.viewport.height } })
        } catch { /* screencast segue */ }
        const stop = await page.startScreencast(
          (frame: ScreencastFrame) => send('frame', frame),
          { quality: config.screencastQuality },
        )
        const offCursor = page.onCursor?.(() => send('cursor', page.cursor))
        let busy = false
        const refresh = setInterval(async () => {
          if (busy) return
          busy = true
          try {
            send('state', { running: true, ...await page.state(), cursor: page.cursor, media: browser.recording?.(session), manual: browser.manual?.has(session) ?? false })
          } catch { res.end() }
          finally { busy = false }
        }, 800)
        const dispose = async () => {
          if (!stops.delete(dispose)) return
          offCursor?.()
          clearInterval(refresh)
          res.end()
          await stop()
        }
        stops.add(dispose)
        res.once('close', () => void dispose().catch(() => undefined))
        if (res.destroyed) await dispose()
        return
      }
      if (req.method === 'POST' && url.pathname === '/panel/navigate') {
        const body = await readBody(req)
        const page = await browser.page(String(body['session'] ?? 'default'))
        await page.navigate(String(body['url'] ?? ''))
        return json(req, res, 200, { ok: true, ...(await page.state()) })
      }
      if (req.method === 'POST' && url.pathname === '/panel/input') {
        const body = await readBody(req)
        const page = await browser.page(String(body['session'] ?? 'default'))
        const modifiers = modifiersOf({
          alt: Boolean(body['alt']), ctrl: Boolean(body['ctrl']),
          meta: Boolean(body['meta']), shift: Boolean(body['shift']),
        })
        if (body['kind'] === 'mouse') {
          await page.dispatchMouse({
            x: Number(body['x']), y: Number(body['y']),
            button: (body['button'] as 'left' | 'middle' | 'right') ?? 'left',
            clickCount: Number(body['clickCount'] ?? 1), modifiers,
          })
        } else if (body['kind'] === 'wheel') {
          await page.dispatchWheel(Number(body['x']), Number(body['y']), Number(body['deltaX'] ?? 0), Number(body['deltaY'] ?? 0))
        } else if (body['kind'] === 'key') {
          await page.dispatchKey({
            key: String(body['key'] ?? ''),
            ...(body['code'] ? { code: String(body['code']) } : {}),
            ...(body['text'] ? { text: String(body['text']) } : {}),
            modifiers,
          })
        } else {
          return json(req, res, 400, { error: 'kind inválido (mouse|key|wheel)' })
        }
        return json(req, res, 200, { ok: true })
      }
      return json(req, res, 404, { error: 'rota desconhecida' })
    } catch (error) {
      if (res.headersSent) { res.end(); return }
      return json(req, res, 500, { error: (error as Error).message })
    }
  }

  return {
    handler,
    token,
    async close() {
      for (const stop of stops) await stop().catch(() => undefined)
      stops.clear()
      await live.close()
    },
  }
}

export function startPanelServer(browser: InternalBrowser, config: PanelConfig = {}): Promise<PanelHandle> {
  const panel = createPanelHandler(browser, config)
  const server: Server = createServer(panel.handler)
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(config.panelPort ?? 0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      resolve({
        port,
        token: panel.token,
        async close() {
          await panel.close()
          await new Promise<void>((r) => server.close(() => r()))
        },
      })
    })
  })
}
