import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InternalBrowser } from '../lib/core.js'

test('barra do Martelo recolhe, abre, fixa e restaura o layout sem afetar outras abas', {
  skip: process.env.MARTELO_CHROME !== '1', timeout: 25000,
}, async () => {
  const bundle = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  const site = createServer((req, res) => {
    if (req.url === '/client.js') {
      res.setHeader('Content-Type', 'text/javascript')
      return res.end(bundle)
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(`<!doctype html><style>
      body {padding:80px}
      header {display:grid;min-height:76px;padding-top:10px;box-sizing:border-box}
      .title {height:30px}
      .tabs {display:flex;position:relative;margin-top:10px;min-height:0}
      [role=tablist] {min-height:25px}
    </style>
    <header><div class="title"><span data-conversation-header-corner></span></div>
    <div class="tabs"><div role="tablist" data-conversation-tabs>
      <button role="tab">Chat</button><button role="tab">Trajetória</button>
      <button role="tab">Navegador</button></div><button>…</button></div></header>
    <div id="other" role="tablist">Outras abas</div>
    <script>window.__ModuleLoader__={load: reg => window.plugin=reg.factory(()=>({}))}</script>
    <script src="/client.js"></script>
    <script>
    (async () => {
      const check = (ok, msg) => { if (!ok) throw Error(msg) }
      let dispose
      const row = document.querySelector('.tabs')
      const bar = document.querySelector('header')
      const full = bar.offsetHeight
      plugin.apply({effect: setup=>{dispose=setup()},slots:{inject(){}}})
      const pin = row.querySelector('.martelo-tab-pin')
      check(pin && !document.querySelector('#other .martelo-tab-pin'), 'escopo')
      const wait = () => new Promise(r=>setTimeout(r,3200))
      await wait()
      check(bar.offsetHeight < full && row.offsetHeight === 12, 'recolher')
      check(getComputedStyle(row,'::after').width === '46px','marcação')
      row.dispatchEvent(new PointerEvent('pointerenter'))
      check(bar.offsetHeight === full, 'abrir')
      pin.click()
      row.dispatchEvent(new PointerEvent('pointerleave'))
      await wait()
      check(bar.offsetHeight === full && pin.getAttribute('aria-pressed') === 'true','fixar')
      pin.click()
      await wait()
      check(row.offsetHeight === 12, 'desafixar')
      row.querySelector('button').focus()
      check(bar.offsetHeight === full, 'teclado')
      dispose()
      check(!pin.isConnected && !row.hasAttribute('data-martelo-tabs') && bar.offsetHeight === full,'remover')
      document.title='passou'
    })().catch(e=>document.title='falhou: '+e.message)
    </script>`)
  })
  await new Promise<void>(resolve => site.listen(0,'127.0.0.1', resolve))
  const dir = await mkdtemp(join(tmpdir(), 'martelo-tabs-'))
  const browser = new InternalBrowser({ headless:true, userDataDir:dir })
  try {
    const address = site.address()
    assert.ok(address && typeof address !== 'string')
    const page = await browser.page()
    await page.navigate('http://127.0.0.1:' + address.port)
    for (let i=0;i<65;i++) {
      await new Promise(r=>setTimeout(r,200))
      const { title } = await page.state()
      if (/^(passou|falhou)/.test(title)) return assert.equal(title,'passou')
    }
    assert.fail('Prazo de teste esgotado')
  } finally {
    await browser.close()
    site.close()
    await rm(dir, {recursive:true,force:true,maxRetries:5,retryDelay:200})
  }
})
