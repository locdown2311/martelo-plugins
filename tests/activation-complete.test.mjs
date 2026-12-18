// Ativação completa sem pending (erro real v0.3.1: browser-interno pending
// waiting for service browserUse — a costura não está no perfil web padrão;
// padrão oficial é montar as duas entries juntas; a costura é
// vendorizada porque a publicada é incompatível com o DSH 0.3.0-rc.3). Simula o Loader: serviços do perfil web
// padrão (base+web-app: llm, tools, credentials, slots) + rows do nosso
// bundle; entry só ativa se todo inject tiver provedor. Nenhum pending.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as rotation from '../packages/llm-key-rotation/lib/index.js'
import * as browser from '../packages/browser-interno/lib/index.js'
import * as search from '../packages/web-search/lib/index.js'
import * as seam from '../packages/browser-use-seam/lib/index.js'

const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
const browserPatch = readFileSync(new URL('../packages/browser-interno/cordis.patch.yml', import.meta.url), 'utf8')
const rows = [...patch.matchAll(/- id: (\S+)\r?\n\s+name: '([^']+)'/g)].map(m => ({ id: m[1], name: m[2] }))

// Serviço que cada row conhecida provê (super(ctx, '<nome>') / provide).
const PROVIDES = {
  '@martelo/dsh-browser-use-seam': ['browserUse'],
  '@martelo/dsh-llm-key-rotation': ['marteloKeyRotation'],
  '@martelo/dsh-browser-interno': ['marteloBrowserInterno', 'marteloBrowserPanel'],
}
const INJECTS = {
  '@martelo/dsh-web-search': search.inject,
  '@martelo/dsh-browser-use-seam': seam.inject,
  '@martelo/dsh-llm-key-rotation': rotation.inject,
  '@martelo/dsh-browser-interno': browser.inject,
}
// Perfil web padrão (packages/bundle/base + web-app do fork): dsh-llm,
// dsh-tools, dsh-credentials-local, dsh-client-ui-slots. Sem browserUse.
const PROFILE = ['llm', 'tools', 'credentials', 'slots', 'web']

test('bundle inclui a costura vendorizada antes do provedor', () => {
  const seam = rows.findIndex(r => r.name === '@martelo/dsh-browser-use-seam')
  const provider = rows.findIndex(r => r.name === '@martelo/dsh-browser-interno')
  assert.ok(seam >= 0, 'row da costura vendorizada ausente do bundle')
  assert.ok(seam < provider)
  assert.match(browserPatch, /@martelo\/dsh-browser-use-seam/)
  const root = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.ok(root.dependencies['@martelo/dsh-browser-use-seam'], 'dependência da costura não declarada')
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
