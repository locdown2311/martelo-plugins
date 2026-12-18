// Replica a inspeção do plugin-manager do dsh (inspectionOf: exige
// dsh.bundle objeto) e confere patch/rows/exports dos três bundles.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const bundles = ['.', 'packages/llm-key-rotation', 'packages/browser-use-seam', 'packages/browser-interno', 'packages/web-search']
const known = new Set(['@martelo/dsh-web-search', '@martelo/dsh-llm-key-rotation', '@martelo/dsh-browser-interno', '@martelo/dsh-browser-use-seam']) // costura vendorizada, pacote interno do bundle

for (const dir of bundles) {
  test(`bundle instalável: ${dir}`, () => {
    const manifest = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'))
    assert.ok(manifest.name && manifest.version && manifest.description)
    // inspectionOf(): bundle = typeof dsh.bundle === 'object'
    assert.equal(typeof manifest.dsh?.bundle, 'object', 'declares no dsh.bundle')
    for (const patch of manifest.dsh.bundle.patch) {
      const file = join(root, dir, patch)
      assert.ok(existsSync(file), `patch existe: ${patch}`)
      const rows = readFileSync(file, 'utf8')
      assert.match(rows, /- insert:/)
      for (const [, name] of rows.matchAll(/name: '([^']+)'/g)) {
        assert.ok(known.has(name), `row referencia pacote existente: ${name}`)
      }
    }
    for (const target of Object.values(manifest.exports)) {
      if (typeof target === 'string' && !target.includes('*')) {
        assert.ok(existsSync(join(root, dir, target)), `export existe: ${target}`)
      }
    }
    assert.ok(existsSync(join(root, dir, manifest.main)), 'main existe (sem build do usuário)')
  })
}

test('client do navegador declara dsh.client e export ./client', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'packages/browser-interno/package.json'), 'utf8'))
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.ok(manifest.exports['./client'])
})
