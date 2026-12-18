import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BrowserPage, CdpClient, keyToCdp, modifiersOf, mouseToCdp,
  panelPointToPage, parseScreencastFrame,
} from '../src/core.ts'
import { startPanelServer } from '../src/panel.ts'
import type { InternalBrowser } from '../src/core.ts'

test('framing screencast: valida frame e metadata; lixo é descartado', () => {
  const frame = parseScreencastFrame({
    data: 'aGVsbG8=', sessionId: 7,
    metadata: { offsetTop: 0, pageScaleFactor: 1, deviceWidth: 1280, deviceHeight: 800, scrollOffsetX: 0, scrollOffsetY: 120 },
  })
  assert.equal(frame?.data, 'aGVsbG8=')
  assert.equal(frame?.metadata.deviceWidth, 1280)
  assert.equal(frame?.metadata.scrollOffsetY, 120)
  assert.equal(parseScreencastFrame({ data: 42 }), undefined)
  assert.equal(parseScreencastFrame(null), undefined)
})

test('screencast: entrega frame da própria sessão e confirma com ack', async () => {
  const sent: { method: string; params: Record<string, unknown>; sessionId?: string }[] = []
  let listener: (m: string) => void = () => undefined
  const cdp = new CdpClient({
    send: (m) => {
      const msg = JSON.parse(m)
      sent.push(msg)
      queueMicrotask(() => listener(JSON.stringify({ id: msg.id, result: {} })))
    },
    onMessage: (fn) => { listener = fn },
    close: () => undefined,
  })
  const page = new BrowserPage(cdp, 'T1', 'S1')
  const frames: unknown[] = []
  const stop = await page.startScreencast((f) => frames.push(f), { quality: 60 })
  assert.ok(sent.some((m) => m.method === 'Page.startScreencast' && m.params['quality'] === 60))
  const other: unknown[] = []
  const unsubscribe = await page.startScreencast(f => other.push(f))
  assert.equal(sent.filter(m => m.method === 'Page.startScreencast').length, 1)
  // frame de outra sessão é ignorado; da própria, entregue + ack
  listener(JSON.stringify({ method: 'Page.screencastFrame', sessionId: 'OUTRA', params: { data: 'x', sessionId: 1, metadata: {} } }))
  listener(JSON.stringify({ method: 'Page.screencastFrame', sessionId: 'S1', params: { data: 'jpeg', sessionId: 9, metadata: { deviceWidth: 800, deviceHeight: 600 } } }))
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(frames.length, 1)
  assert.ok(sent.some((m) => m.method === 'Page.screencastFrameAck' && m.params['sessionId'] === 9))
  assert.deepEqual(other, frames)
  assert.equal(sent.filter(m => m.method === 'Page.screencastFrameAck').length, 1)
  await stop()
  assert.equal(sent.some(m => m.method === 'Page.stopScreencast'), false)
  await unsubscribe()
  assert.ok(sent.some((m) => m.method === 'Page.stopScreencast'))
})

test('clique do painel → página: escala e letterbox', () => {
  // imagem 640x400 exibindo página 1280x800: escala 0.5
  assert.deepEqual(
    panelPointToPage({ offsetX: 320, offsetY: 200 }, { width: 640, height: 400 }, { width: 1280, height: 800 }),
    { x: 640, y: 400 },
  )
  // letterbox: imagem 640x640, página 1280x800 desenhada 640x400 com pad 120
  assert.deepEqual(
    panelPointToPage({ offsetX: 320, offsetY: 320 }, { width: 640, height: 640 }, { width: 1280, height: 800 }),
    { x: 640, y: 400 },
  )
  // fora da área desenhada: prende na borda
  assert.deepEqual(
    panelPointToPage({ offsetX: 0, offsetY: 0 }, { width: 640, height: 640 }, { width: 1280, height: 800 }),
    { x: 0, y: 0 },
  )
})

test('mouse/tecla → CDP Input', () => {
  assert.deepEqual(mouseToCdp({ x: 10, y: 20 }).map((m) => m['type']),
    ['mouseMoved', 'mousePressed', 'mouseReleased'])
  assert.equal(mouseToCdp({ x: 1, y: 2, button: 'right' })[1]['button'], 'right')
  assert.deepEqual(keyToCdp({ key: 'a', code: 'KeyA', text: 'a' }).map((m) => m['type']), ['keyDown', 'keyUp'])
  assert.deepEqual(keyToCdp({ key: 'Enter', code: 'Enter' }).map((m) => m['type']), ['rawKeyDown', 'keyUp'])
  assert.equal(modifiersOf({ ctrl: true, shift: true }), 2 | 8)
})

test('registro client: aba Navegador no slot conversation.view', async () => {
  const { registerBrowserView } = await import('../src/client/register.ts')
  let entry: Record<string, unknown> | undefined
  let component: unknown
  const ctx = {
    slots: {
      inject: (slot: string, register: () => unknown) => {
        assert.equal(slot, 'conversation.view')
        return register()
      },
      register: (e: Record<string, unknown>, c: unknown) => { entry = e; component = c; return e },
    },
    effect: () => undefined,
  }
  registerBrowserView(ctx as never, {}, () => null)
  assert.equal(entry?.['id'], 'martelo-browser')
  assert.equal((entry?.['label'] as () => string)(), 'Navegador')
  assert.equal(typeof component, 'function', 'componente é o 2º argumento do register')
  assert.equal(entry?.['component'], undefined)
})

test('canal do painel: token, estado, frames SSE e input despachado', async () => {
  const dispatched: unknown[] = []
  const fakePage = {
    state: async () => ({ url: 'https://example.com', title: 'Exemplo', viewport: { width: 1280, height: 800 } }),
    navigate: async (url: string) => { dispatched.push(['navigate', url]) },
    dispatchMouse: async (input: unknown) => { dispatched.push(['mouse', input]) },
    dispatchKey: async (input: unknown) => { dispatched.push(['key', input]) },
    dispatchWheel: async (...args: unknown[]) => { dispatched.push(['wheel', args]) },
    startScreencast: async (onFrame: (f: unknown) => void) => {
      onFrame({ data: 'jpeg64', sessionId: 1, metadata: { deviceWidth: 1280, deviceHeight: 800 } })
      return async () => undefined
    },
  }
  const fakeBrowser = { running: true, peek: () => fakePage, page: async () => fakePage } as unknown as InternalBrowser
  const panel = await startPanelServer(fakeBrowser, { panelToken: 'segredo-do-painel' })
  try {
    const base = `http://127.0.0.1:${panel.port}`
    assert.equal((await fetch(`${base}/panel/state`)).status, 401)
    const headers = { 'x-martelo-panel-token': 'segredo-do-painel', 'content-type': 'application/json' }
    const state = await (await fetch(`${base}/panel/state`, { headers })).json() as { title: string }
    assert.equal(state.title, 'Exemplo')

    const frames = await fetch(`${base}/panel/frames?token=segredo-do-painel`)
    const reader = frames.body?.getReader()
    let received = ''
    while (!received.includes('jpeg64')) {
      const chunk = await reader?.read()
      if (!chunk || chunk.done) break
      received += new TextDecoder().decode(chunk.value)
    }
    assert.match(received, /event: state/)
    assert.match(received, /event: frame/)
    await reader?.cancel()

    await fetch(`${base}/panel/input`, {
      method: 'POST', headers,
      body: JSON.stringify({ kind: 'mouse', x: 100, y: 50, ctrl: true }),
    })
    await fetch(`${base}/panel/input`, {
      method: 'POST', headers,
      body: JSON.stringify({ kind: 'key', key: 'Enter', code: 'Enter' }),
    })
    await fetch(`${base}/panel/navigate`, {
      method: 'POST', headers, body: JSON.stringify({ url: 'https://example.org' }),
    })
    assert.deepEqual(dispatched, [
      ['mouse', { x: 100, y: 50, button: 'left', clickCount: 1, modifiers: 2 }],
      ['key', { key: 'Enter', code: 'Enter', modifiers: 0 }],
      ['navigate', 'https://example.org'],
    ])
  } finally { await panel.close() }
})
