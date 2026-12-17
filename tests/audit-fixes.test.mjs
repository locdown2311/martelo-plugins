// Auditoria pré-entrega: CORS do painel, rota webServer, duplicados, files.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(root, p), 'utf8')

test('painel: sem CORS *, sem porta/token fixos no patch', () => {
  const panel = read('packages/browser-interno/src/panel.ts')
  assert.doesNotMatch(panel, /access-control-allow-origin': '\*'/)
  assert.match(panel, /corsOrigin/)
  for (const patch of ['cordis.patch.yml', 'packages/browser-interno/cordis.patch.yml']) {
    assert.doesNotMatch(read(patch), /4317|martelo-local/)
  }
  assert.match(read('packages/browser-interno/src/index.ts'), /\/martelo-panel/)
})

test('ferramentas: registro duplicado não quebra, signal respeitado', () => {
  const index = read('packages/browser-interno/src/index.ts')
  assert.match(index, /try \{ ctx\.tools\.register/)
  assert.match(index, /exec\?\.signal\?\.aborted/)
})

test('rotação: DUPLICATE_ADAPTER degrada, credencial nomeia onde cadastrar', () => {
  assert.match(read('packages/llm-key-rotation/src/index.ts'), /DUPLICATE_ADAPTER/)
  assert.match(read('packages/llm-key-rotation/src/adapter.ts'), /cofre de credenciais do dsh/)
  assert.match(read('packages/llm-key-rotation/src/index.ts'), /process\.env\[ref\]/)
})

test('instalação via Git simulada: files e file: resolvem no repo', () => {
  for (const dir of ['.', 'packages/browser-interno', 'packages/llm-key-rotation', 'packages/browser-use-seam']) {
    const manifest = JSON.parse(read(join(dir, 'package.json')))
    assert.equal(manifest.engines.dsh, '^0.3.0-rc.3', dir)
    for (const file of manifest.files ?? []) assert.ok(existsSync(join(root, dir, file)), `${dir}:${file}`)
    for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) {
      assert.ok(spec.startsWith('file:'), `${name} ${spec}`)
      assert.ok(existsSync(join(root, dir, spec.slice(5), 'package.json')), name)
    }
  }
})
