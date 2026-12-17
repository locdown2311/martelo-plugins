// Contrato da costura vendorizada: registro exclusivo, segundo registro
// falha, dispose libera o slot, apply provê ctx.browserUse via provide.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply, inject, name } from '../src/index.ts'

function fakeCtx() {
  const services = new Map()
  const disposers = []
  return {
    services,
    effect(fn) {
      const dispose = fn()
      disposers.push(dispose)
      return dispose
    },
    provide(serviceName, value) {
      services.set(serviceName, value)
      return () => services.delete(serviceName)
    },
  }
}

test('apply provê browserUse sem inject', () => {
  assert.equal(name, 'browser-use')
  assert.deepEqual(inject, [])
  const ctx = fakeCtx()
  apply(ctx)
  assert.ok(ctx.services.get('browserUse'))
})

test('registro exclusivo: segundo falha, dispose libera', async () => {
  const ctx = fakeCtx()
  apply(ctx)
  const registry = ctx.services.get('browserUse')
  const release = registry.register('martelo-browser-interno')
  assert.equal(registry.providerName, 'martelo-browser-interno')
  assert.throws(() => registry.register('outro'), /already registered/)
  assert.throws(() => registry.register('martelo-browser-interno'), /already registered/)
  await release()
  assert.equal(registry.providerName, undefined)
  const release2 = registry.register('outro')
  assert.equal(registry.providerName, 'outro')
  await release2()
})
