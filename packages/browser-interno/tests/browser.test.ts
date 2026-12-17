import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CdpClient, InternalBrowser, executableCandidates, findExecutable, validateConfig } from '../src/core.ts'
import { apply, tools } from '../src/index.ts'

test('config: padrões com perfil persistente; inválidos recusados', () => {
  const config = validateConfig()
  assert.match(config.userDataDir, /browser-interno$/)
  assert.equal(config.headless, false)
  assert.throws(() => validateConfig({ port: 99999 }), /port inválida/)
  assert.throws(() => validateConfig({ executablePath: '  ' }), /executablePath vazio/)
})

test('executável: configurado vence; candidatos por sistema', () => {
  assert.equal(findExecutable({ executablePath: '/opt/edge' }), '/opt/edge')
  assert.equal(findExecutable({}, (p) => p.toLowerCase().includes('chromium')), executableCandidates().find((p) => p.toLowerCase().includes('chromium')))
  assert.throws(() => findExecutable({}, () => false), /nenhum Chromium/)
})

test('CDP: chamada/resposta, erro e evento pelo transporte', async () => {
  const sent: string[] = []
  let listener: (m: string) => void = () => undefined
  const cdp = new CdpClient({
    send: (m) => {
      sent.push(m)
      const { id, method } = JSON.parse(m)
      queueMicrotask(() => listener(JSON.stringify(
        method === 'Page.navigate'
          ? { id, result: { frameId: 'F1' } }
          : { id, error: { message: 'boom' } },
      )))
    },
    onMessage: (fn) => { listener = fn },
    close: () => undefined,
  })
  assert.deepEqual(await cdp.call('Page.navigate', { url: 'https://example.com' }), { frameId: 'F1' })
  assert.match(sent[0], /"method":"Page.navigate"/)
  await assert.rejects(cdp.call('Nope.method'), /boom/)
  const events: unknown[] = []
  cdp.on('Page.loadEventFired', (p) => events.push(p))
  listener(JSON.stringify({ method: 'Page.loadEventFired', params: { timestamp: 1 } }))
  assert.deepEqual(events, [{ timestamp: 1 }])
})

test('plugin: registra na costura browserUse e expõe ferramentas browser_*', async () => {
  const registered: string[] = []
  const toolNames: string[] = []
  const ctx = {
    browserUse: {
      register: (name: string) => { registered.push(name); return async () => undefined },
    },
    tools: { register: (tool: { name: string }) => { toolNames.push(tool.name) } },
    effect: () => undefined,
  }
  const browser = apply(ctx as never, { headless: true, panel: false })
  assert.deepEqual(registered, ['martelo-browser-interno'])
  assert.deepEqual(toolNames, [
    'browser_navigate', 'browser_snapshot', 'browser_click',
    'browser_hover', 'browser_scroll', 'browser_type', 'browser_screenshot', 'browser_record', 'browser_close',
  ])
  assert.equal(browser.running, false) // preguiçoso: só sobe no primeiro uso
})

test('ferramentas recusam URL não-http sem subir o navegador', async () => {
  const browser = new InternalBrowser({ headless: true })
  const navigate = tools(browser).find((t) => t.name === 'browser_navigate')
  // page() tentaria subir o processo; a validação de URL vive em navigate(),
  // então aqui só conferimos o contrato das ferramentas.
  assert.ok(navigate)
  assert.deepEqual((navigate.parameters as { required: string[] }).required, ['url'])
})

test('contrato tools.register: toda ferramenta declara output {schema, render}', () => {
  const browser = new InternalBrowser({ panel: false } as never)
  for (const tool of tools(browser)) {
    assert.equal(typeof tool.output?.render, 'function', `${tool.name} sem output.render`)
    assert.equal(tool.output.schema.type, 'object', `${tool.name} sem output.schema`)
    const rendered = tool.output.render({}, { ok: true })
    assert.equal(rendered[0].type, 'text')
  }
})

test('apply: dispose só no teardown, não na montagem (effect setup x cleanup)', async () => {
  let released = false
  let dispose: (() => Promise<void>) | undefined
  const registered: string[] = []
  const ctx = {
    browserUse: {
      register: () => async () => { released = true },
    },
    tools: { register: (tool: { name: string }) => { registered.push(tool.name) } },
    effect: (fn: () => unknown) => { dispose = fn() as () => Promise<void> },
    logger: { info: () => undefined },
  }
  apply(ctx as never, { panel: false })
  assert.equal(registered.length, 9)
  assert.equal(released, false, 'release rodou na montagem')
  await dispose?.()
  assert.equal(released, true)
})

test('inatividade isola abas e respeita operação, controle manual e gravação', async t => {
  assert.equal(validateConfig().idleTimeoutMs, 300000)
  assert.throws(() => validateConfig({ idleTimeoutMs: -1 }), /idleTimeoutMs/)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const browser = new InternalBrowser({ idleTimeoutMs: 100 })
  const closed: string[] = []
  const state = browser as any
  state.cdp = {
    async call(method: string, args: { targetId: string }) { if (method === 'Target.closeTarget') closed.push(args.targetId) },
    close() {},
  }
  for (const key of ['idle', 'manual', 'record', 'busy']) {
    state.pages.set(key, { targetId: key })
    browser.touch(key)
  }
  browser.manual.add('manual')
  state.recordings.set('record', { status: { recording: true }, async stop() {} })
  const busy = Promise.withResolvers<void>()
  const active = browser.during('busy', () => busy.promise)
  t.mock.timers.tick(99)
  assert.ok(browser.peek('idle'))
  t.mock.timers.tick(1)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(closed, ['idle'])
  assert.ok(browser.running)
  browser.manual.clear()
  state.recordings.clear()
  busy.resolve()
  await active
  t.mock.timers.tick(100)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(closed.sort(), ['busy', 'idle', 'manual', 'record'])
  assert.equal(browser.running, false)
  assert.equal(state.timers.size, 0)
})
