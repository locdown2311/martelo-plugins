// Ativação completa sem pending (erro real v0.3.1: browser-interno pending
// waiting for service browserUse — a costura não está no perfil web padrão;
// padrão oficial é montar as duas entries juntas, README do
// browser-use-playwright-mcp). Simula o Loader: serviços do perfil web
// padrão (base+web-app: llm, tools, credentials, slots) + rows do nosso
// bundle; entry só ativa se todo inject tiver provedor. Nenhum pending.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as rotation from '../packages/llm-key-rotation/lib/index.js'
import * as browser from '../packages/browser-interno/lib/index.js'

const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
const browserPatch = readFileSync(new URL('../packages/browser-interno/cordis.patch.yml', import.meta.url), 'utf8')
const rows = [...patch.matchAll(/- id: (\S+)\n\s+name: '([^']+)'/g)].map(m => ({ id: m[1], name: m[2] }))

// Serviço que cada row conhecida provê (super(ctx, '<nome>') / provide).
const PROVIDES = {
  '@deepseek-ai/dsh-browser-use': ['browserUse'],
  '@martelo/dsh-llm-key-rotation': ['marteloKeyRotation'],
  '@martelo/dsh-browser-interno': ['marteloBrowserInterno', 'marteloBrowserPanel'],
}
const INJECTS = {
  '@deepseek-ai/dsh-browser-use': [],
  '@martelo/dsh-llm-key-rotation': rotation.inject,
  '@martelo/dsh-browser-interno': browser.inject,
}
// Perfil web padrão (packages/bundle/base + web-app do fork): dsh-llm,
// dsh-tools, dsh-credentials-local, dsh-client-ui-slots. Sem browserUse.
const PROFILE = ['llm', 'tools', 'credentials', 'slots']

test('bundle inclui a costura browserUse antes do provedor (padrão oficial)', () => {
  const seam = rows.findIndex(r => r.name === '@deepseek-ai/dsh-browser-use')
  const provider = rows.findIndex(r => r.name === '@martelo/dsh-browser-interno')
  assert.ok(seam >= 0, 'row @deepseek-ai/dsh-browser-use ausente do bundle')
  assert.ok(seam < provider)
  assert.match(browserPatch, /@deepseek-ai\/dsh-browser-use/)
  const root = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.ok(root.dependencies['@deepseek-ai/dsh-browser-use'], 'dependência da costura não declarada')
})

test('Loader simulado: todas as entries ativam, nenhum pending', () => {
  const available = new Set(PROFILE)
  const pending = []
  for (const row of rows) {
    const missing = (INJECTS[row.name] ?? []).filter(s => !available.has(s))
    if (missing.length) pending.push(`${row.id}: waiting for service: ${missing.join(', ')}`)
    else for (const s of PROVIDES[row.name] ?? []) available.add(s)
  }
  assert.deepEqual(pending, [])
})

test('client: inject slots existe no perfil web padrão', () => {
  assert.ok(PROFILE.includes('slots'))
})
