// Replica o carregamento do client-modules do dsh: o arquivo servido
// (lib/client.js) executa num sandbox com window.__ModuleLoader__ e TEM que
// registrar o id do pacote; a factory resolve com require da tabela de
// módulos (react baseline) e devolve name/inject/apply do plugin client.
// Erro real 17/12/2026: "loaded without registering ... via __ModuleLoader__.load".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const code = readFileSync(new URL('../packages/browser-interno/lib/client.js', import.meta.url), 'utf8')
const manifest = JSON.parse(readFileSync(new URL('../packages/browser-interno/package.json', import.meta.url), 'utf8'))

test('client.js registra @martelo/dsh-browser-interno via __ModuleLoader__.load', () => {
  const registrations = []
  const sandbox = { window: { __ModuleLoader__: { load: (reg) => registrations.push(reg) } }, console }
  vm.runInNewContext(code, sandbox)
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].id, '@martelo/dsh-browser-interno')
  assert.equal(registrations[0].id, manifest.name)
  assert.equal(typeof registrations[0].factory, 'function')
})

test('factory resolve com require(react) e apply registra aba Navegador', () => {
  let registration
  const sandbox = { window: { __ModuleLoader__: { load: (reg) => { registration = reg } } }, console }
  vm.runInNewContext(code, sandbox)
  const requested = []
  const react = {
    createElement: (...args) => ({ args }),
    useEffect() {}, useRef: () => ({ current: null }), useState: (v) => [v, () => {}],
  }
  const plugin = registration.factory((id) => { requested.push(id); if (id === 'react') return react; throw new Error(`externo inesperado: ${id}`) })
  assert.deepEqual(requested, ['react'])
  assert.equal(plugin.name, undefined)
  assert.deepEqual([...plugin.inject], ['slots'])
  assert.equal(typeof plugin.apply, 'function')
  assert.equal(typeof plugin.BrowserPanel, 'function')
  const registered = []
  const ctx = { slots: { inject: (slot, fn) => fn(), register: (entry, component) => registered.push({ entry, component }) } }
  plugin.apply(ctx, { panelBase: { get: () => undefined } })
  assert.equal(registered.length, 1)
  assert.equal(registered[0].entry.name, 'conversation.view')
  assert.equal(registered[0].entry.label(), 'Navegador')
  assert.equal(typeof registered[0].component, 'function')
})

test('exports ./client aponta para lib/client.js e dsh.client web', () => {
  assert.equal(manifest.exports['./client'], './lib/client.js')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.deepEqual(manifest.dsh.client.inject, ['@deepseek-ai/dsh-client-ui-renderer', '@deepseek-ai/dsh-client-ui-conversation'])
  assert.equal(manifest.engines.dsh, '^0.3.0-rc.3')
  // inject é declaração por nome, não dependência de registro:
  for (const section of ['dependencies', 'peerDependencies', 'devDependencies']) {
    for (const name of Object.keys(manifest[section] ?? {})) assert.ok(!name.startsWith('@deepseek-ai/'), name)
  }
})

test('painel desenha o cursor sobre o frame, oferece captura e oculta o cursor no controle manual', () => {
  let registration
  vm.runInNewContext(code, { window: { __ModuleLoader__: { load(reg) { registration = reg } } } })
  const state = []
  let i = 0
  let mount
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useRef: current => ({ current }),
    useEffect: fn => { mount = fn },
    useState(initial) {
      const index = i++
      if (!(index in state)) state[index] = initial
      return [state[index], v => { state[index] = typeof v === 'function' ? v(state[index]) : v }]
    },
  }
  const plugin = registration.factory(() => react)
  const render = () => {
    i = 0
    return JSON.stringify(plugin.BrowserPanel({ panelBase: '', panelToken: '' }))
  }
  assert.match(render(), /Capturar PNG/)
  assert.equal(typeof mount, 'function')
  state[0] = { data: 'jpeg', metadata: { deviceWidth: 1280, deviceHeight: 800 } }
  state[1] = { cursor: { x: 123, y: 405, pulse: true }, media: { recording: true, durationMs: 3000 } }
  const active = render()
  assert.match(active, /translate\(123px,405px\)/)
  assert.match(active, /Parar · 3 s/)
  state[state.indexOf(false)] = true
  assert.doesNotMatch(render(), /Cursor do agente/)
})
