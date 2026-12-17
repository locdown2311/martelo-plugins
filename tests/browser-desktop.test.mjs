import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InternalBrowser, tools, startPanelServer } from '../packages/browser-interno/lib/index.js'
import { registerBrowserView } from '../packages/browser-interno/src/client/register.ts'

test('a vista e o agente usam a conversa ativa, mesmo com outra sessão nos argumentos', async () => {
  let render
  const slots = {
    inject: (_, fn) => fn(),
    register: (entry, component) => { render = id => component(entry.inject(id)) },
  }
  registerBrowserView({ slots }, {}, props => props.session)
  const browser = new InternalBrowser()
  browser.manual.add(render('A'))
  const close = tools(browser).find(t => t.name === 'browser_close')
  await assert.rejects(close.execute({ session: 'B' }, { agent: { session: { id: 'A' } } }), /Controle manual/)
  await close.execute({ session: 'A' }, { agent: { session: { id: 'B' } } })
})

test('Chrome real, painel Desktop, controle manual, histórico e duas conversas', {
  skip: process.env.MARTELO_CHROME !== '1', timeout: 30000,
}, async () => {
  const site = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end('<title>' + req.url + '</title><button style="width:200px;height:100px" onclick="document.title=123">Clique</button><input style="position:absolute;left:300px;top:0;height:60px" oninput="document.title=this.value">')
  })
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + site.address().port
  const dir = await mkdtemp(join(tmpdir(), 'martelo-chrome-'))
  const browser = new InternalBrowser({ headless: true, userDataDir: dir, timeoutMs: 6000 })
  const panel = await startPanelServer(browser)
  const request = async (path, body) => {
    const response = await fetch('http://127.0.0.1:' + panel.port + '/martelo-panel/panel/' + path + '?session=A', {
      headers: { 'x-martelo-panel-token': panel.token, 'content-type': 'application/json' },
      ...body && { method: 'POST', body: JSON.stringify({ session: 'A', ...body }) },
    })
    const result = await response.json()
    assert.equal(response.status, 200, result.error)
    return result
  }
  const run = (name, args = {}) => tools(browser).find(t => t.name === 'browser_' + name).execute(args, { agent: { session: { id: 'A' } } })
  const waitTitle = async expected => {
    for (let i = 0; i < 20; i++) {
      const preview = await request('preview')
      if (preview.title === expected) return preview
      await new Promise(r => setTimeout(r, 75))
    }
    assert.fail('Título esperado: ' + expected)
  }
  try {
    const [a, same] = await Promise.all([browser.page('A'), browser.page('A')])
    assert.equal(a, same)
    await run('navigate', { url: base + '/one' })
    const preview = await waitTitle('/one')
    assert.equal(preview.frame.metadata.deviceWidth, 1280)
    assert.match(preview.frame.data, /^\/9j/)
    assert.equal((await (await browser.page('B')).state()).url, 'about:blank')
    await request('control', { manual: true })
    await assert.rejects(run('click', { target: 'button' }), /Controle manual/)
    await request('input', { kind: 'mouse', x: 50, y: 40 })
    await waitTitle('123')
    await request('input', { kind: 'mouse', x: 340, y: 20 })
    for (const text of ['a', 'b']) await request('input', { kind: 'key', key: text, text })
    await waitTitle('ab')
    await request('input', { kind: 'key', key: 'Backspace', code: 'Backspace' })
    await waitTitle('a')
    await request('control', { manual: false })
    await run('navigate', { url: base + '/two' })
    await waitTitle('/two')
    await request('history', { action: 'back' })
    assert.equal((await request('preview')).url, base + '/one')
    await request('history', { action: 'forward' })
    await waitTitle('/two')
  } finally {
    await panel.close()
    await browser.close()
    site.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 })
  }
})
