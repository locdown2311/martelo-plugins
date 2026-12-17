// Guarda de ativação no Cordis (erros reais de 17/12/2026 no perfil do Igor):
// 1. `export default apply` faz o Loader (unwrapExports: exports.default ??
//    exports) descartar name/inject -> "cannot get property X without inject"
//    (postmortem 0001 do dsh). Plugin namespace não tem default.
// 2. Setar ctx.<nome> sem ctx.provide lança "cannot set property ... without
//    provide"; ler serviço opcional sem inject lança idem — usar ctx.get.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as rotation from '../packages/llm-key-rotation/lib/index.js'
import * as browser from '../packages/browser-interno/lib/index.js'
import { readFileSync } from 'node:fs'

const unwrapExports = (exports) => exports.default ?? exports

for (const [label, mod, inject] of [
  ['rotação', rotation, ['llm']],
  ['navegador', browser, ['browserUse', 'tools']],
]) {
  test(`${label}: sem default, unwrapExports preserva name/inject/apply`, () => {
    assert.equal('default' in mod, false)
    const unwrapped = unwrapExports(mod)
    assert.equal(unwrapped, mod)
    assert.deepEqual(unwrapped.inject, inject)
    assert.equal(typeof unwrapped.apply, 'function')
    assert.ok(unwrapped.name)
  })
}

test('client: bundle registra via __ModuleLoader__ (não ESM solto)', () => {
  const code = readFileSync(new URL('../packages/browser-interno/lib/client.js', import.meta.url), 'utf8')
  assert.match(code, /window\.__ModuleLoader__\.load\(\{/)
  assert.match(code, /id: '@martelo\/dsh-browser-interno'/)
  assert.doesNotMatch(code, /^(import|export)\s/m)
})

// Contexto que imita a guarda do Cordis: get/set de serviço sem
// inject/provide lança; provide/get/effect/on/logger são do núcleo.
function guardedCtx(services) {
  const provided = new Map()
  const core = {
    logger: { info() {}, warn() {} },
    on: () => () => {},
    effect: () => {},
    provide(name, value) { provided.set(name, value); return () => provided.delete(name) },
    set(name, value) {
      if (!provided.has(name)) throw new Error(`cannot set property "${name}" without provide`)
      provided.set(name, value)
    },
    get: (name) => services[name],
    _provided: provided,
  }
  return new Proxy(core, {
    get(target, prop) {
      if (prop in target) return target[prop]
      if (prop in services) return services[prop]
      throw new Error(`cannot get property "${String(prop)}" without inject`)
    },
    set(target, prop, value) {
      throw new Error(`cannot set property "${String(prop)}" without provide`)
    },
  })
}

test('rotação ativa sob a guarda: provide marteloKeyRotation, credentials via get', () => {
  const ctx = guardedCtx({
    llm: { registerAdapter: () => () => {} },
    // credentials ausente de propósito: ctx.get devolve undefined, sem lançar
  })
  rotation.apply(ctx, {
    routes: {
      nim: {
        keys: [{ ref: 'NVIDIA_API_KEY_1', rpm: 40 }],
        adapter: { nim: true, models: [{ id: 'meta/llama-3.3-70b-instruct' }] },
      },
    },
  })
  assert.ok(ctx._provided.get('marteloKeyRotation')?.acquire)
})

test('navegador ativa sob a guarda: inject browserUse/tools, provide painel', async () => {
  const registered = []
  const ctx = guardedCtx({
    browserUse: { register: () => async () => {} },
    tools: { register: (tool) => registered.push(tool.name) },
  })
  browser.apply(ctx, { panel: false })
  assert.ok(registered.includes('browser_navigate'))
  assert.ok(ctx._provided.has('marteloBrowserInterno'))
  assert.ok(ctx._provided.has('marteloBrowserPanel'))
})
