import test from 'node:test'
import assert from 'node:assert/strict'
import type { BrowserPage } from '../src/core.ts'
import { LivePreviews } from '../src/preview.ts'

function tab(name: string) {
  let send: (data: string) => void = () => {}
  const stats = { stops: 0, states: 0 }
  const page = {
    async state() {
      stats.states++
      return { viewport: { width: 800, height: 600 } }
    },
    async startScreencast(receive: (frame: unknown) => void) {
      send = data => receive({ data, metadata: {} })
      send(name)
      return async () => { stats.stops++ }
    },
  } as unknown as BrowserPage
  return { page, stats, emit: (data: string) => send(data) }
}

test('prévia separa abas, pula quadros antigos e acorda quando há novidade', async () => {
  const live = new LivePreviews()
  const a = tab('A'), b = tab('B')
  const first = await live.next(a.page, 0)
  assert.equal((await live.next(b.page, first.serial)).frame?.data, 'B')
  a.emit('A2')
  a.emit('A3')
  const latest = await live.next(a.page, first.serial)
  assert.equal(latest.frame?.data, 'A3')
  const waiting = live.next(a.page, latest.serial)
  setImmediate(() => a.emit('A4'))
  assert.equal((await waiting).frame?.data, 'A4')
  assert.equal(a.stats.states, 1)
  await live.close()
  assert.equal(a.stats.stops, 1)
  assert.equal(b.stats.stops, 1)
})

test('prévia libera captura inativa e permite reabrir', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const live = new LivePreviews()
  const a = tab('A')
  const first = await live.next(a.page, 0)
  t.mock.timers.tick(1500)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(a.stats.stops, 1)
  assert.equal((await live.next(a.page, first.serial)).frame?.data, 'A')
  await live.close()
  assert.equal(a.stats.stops, 2)
})

test('prévia usa JPEG quando o Chromium rejeita a transmissão', async () => {
  const live = new LivePreviews()
  const a = tab('A')
  a.page.startScreencast = async () => { throw Error('indisponível') }
  a.page.screenshot = async () => 'jpeg'
  const result = await live.next(a.page, 0)
  assert.equal(result.frame?.data, 'jpeg')
  assert.equal(result.fallback, true)
  await live.close()
})
