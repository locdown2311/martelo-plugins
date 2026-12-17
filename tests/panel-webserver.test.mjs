// Contrato real do ctx.webServer (fork packages/host/webserver/src/index.ts):
// register({kind:'prefix', path, auth, handler(req,res,peer)}) -> disposer;
// prefix p casa p e p/<...>; auth 'required' sem peer = 503/401.
// E o padrão oficial de montagem (client-connection): ctx.inject(['webServer'],
// cb) espera o serviço — ler ctx.get uma vez na montagem é corrida e foi a
// causa do "canal do painel desconectado" (rota nunca registrada).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { apply } from '../packages/browser-interno/lib/index.js'

function fakeWebServer() {
  const prefixes = new Map()
  return {
    prefixes,
    register(route) {
      assert.equal(route.kind, 'prefix')
      if (prefixes.has(route.path)) throw new Error(`webserver: duplicate prefix route "${route.path}"`)
      prefixes.set(route.path, route)
      return () => prefixes.delete(route.path)
    },
    // Dispatch igual ao handle() oficial: longest-prefix, auth required exige peer.
    async dispatch(req, res, peer = { id: 'peer' }) {
      const { pathname } = new URL(req.url, 'http://x')
      let best
      for (const [prefix, route] of prefixes) {
        if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) continue
        if (!best || prefix.length > best.path.length) best = route
      }
      if (!best) { res.writeHead(404); res.end(); return }
      if ((best.auth ?? 'required') === 'required' && !peer) { res.writeHead(503); res.end('authentication unavailable'); return }
      await best.handler(req, res, peer)
    },
  }
}

function fakeCtx() {
  const services = new Map()
  const waiters = []
  const ctx = {
    browserUse: { register: () => async () => {} },
    tools: { register: () => {} },
    effect: () => {},
    logger: { info: () => {} },
    provide: (name, value) => { services.set(name, value); return () => services.delete(name) },
    set: (name, value) => services.set(name, value),
    get: (name) => services.get(name),
    // Cordis: inject espera os serviços e só então chama o callback.
    inject(deps, cb) {
      const ready = () => deps.every((d) => services.has(d))
      const run = () => cb(Object.fromEntries(deps.map((d) => [d, services.get(d)])))
      if (ready()) run(); else waiters.push({ ready, run })
    },
    _provide(name, value) {
      services.set(name, value)
      for (const w of [...waiters]) if (w.ready()) { waiters.splice(waiters.indexOf(w), 1); w.run() }
    },
  }
  return ctx
}

async function serve(webServer) {
  const server = createServer((req, res) => { void webServer.dispatch(req, res) })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return { server, base: `http://127.0.0.1:${server.address().port}` }
}

test('rota do painel registra quando o webServer sobe DEPOIS do plugin (corrida)', async () => {
  const ctx = fakeCtx()
  const webServer = fakeWebServer()
  apply(ctx, { headless: true }) // webServer ainda não existe
  assert.equal(webServer.prefixes.size, 0)
  ctx._provide('webServer', webServer) // serviço sobe depois
  assert.ok(webServer.prefixes.has('/martelo-panel'), 'rota registrada via ctx.inject')
  assert.equal(webServer.prefixes.get('/martelo-panel').auth, 'required')

  const { server, base } = await serve(webServer)
  try {
    const state = await fetch(`${base}/martelo-panel/panel/state?session=default`)
    assert.equal(state.status, 200)
    assert.equal((await state.json()).running, false)
    const unknown = await fetch(`${base}/martelo-panel/panel/nada`)
    assert.equal(unknown.status, 404)
    assert.match((await unknown.json()).error, /rota desconhecida/)
  } finally { server.close() }
})

test('painel ocioso informa estado sem iniciar Chromium', async () => {
  const ctx = fakeCtx()
  const webServer = fakeWebServer()
  ctx._provide('webServer', webServer)
  apply(ctx, { headless: true, executablePath: '/nao/existe/chromium' })
  const { server, base } = await serve(webServer)
  try {
    const res = await fetch(`${base}/martelo-panel/panel/frames?session=default`)
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type'), /text\/event-stream/)
    const body = await res.text()
    assert.match(body, /event: state/)
    assert.match(body, /"running":false/)
    for (const endpoint of ['preview', 'state']) {
      const response = await fetch(base + '/martelo-panel/panel/' + endpoint)
      assert.equal((await response.json()).running, false)
    }
  } finally { server.close() }
})
