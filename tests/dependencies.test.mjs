// Nenhuma dependência externa incompatível (erro real v0.3.2:
// @deepseek-ai/dsh-browser-use@0.1.6-alpha.1 do registro é incompatível
// com o DSH 0.3.0-rc.3). O bundle instala só com o que está no Git +
// serviços do perfil padrão: dependências só file: internas, nenhum
// @deepseek-ai/* em dependencies/peerDependencies/devDependencies, e
// peer opcional restante (react, provido pelo host) aceita qualquer versão.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifests = [
  'package.json',
  'packages/llm-key-rotation/package.json',
  'packages/browser-use-seam/package.json',
  'packages/browser-interno/package.json',
  'packages/web-search/package.json',
]

for (const rel of manifests) {
  test(`sem dependência de registro incompatível: ${rel}`, () => {
    const manifest = JSON.parse(readFileSync(join(root, rel), 'utf8'))
    for (const field of ['dependencies', 'peerDependencies', 'devDependencies', 'optionalDependencies']) {
      for (const [dep, range] of Object.entries(manifest[field] ?? {})) {
        assert.ok(!dep.startsWith('@deepseek-ai/'), `${rel}: ${field} declara ${dep} (registro incompatível)`)
        if (field === 'dependencies') {
          assert.ok(range.startsWith('file:'), `${rel}: dependência ${dep}@${range} não é file: interna`)
          const target = join(root, dirname(rel), range.slice('file:'.length))
          assert.ok(existsSync(join(target, 'package.json')), `${rel}: ${dep} aponta para pacote existente`)
        }
        if (field === 'peerDependencies') {
          assert.equal(manifest.peerDependenciesMeta?.[dep]?.optional, true, `${rel}: peer ${dep} tem que ser opcional`)
          assert.equal(range, '*', `${rel}: peer ${dep} tem que aceitar a versão do host`)
        }
      }
    }
  })
}

test('patches só referenciam pacotes @martelo internos', () => {
  for (const rel of ['cordis.patch.yml', 'packages/llm-key-rotation/cordis.patch.yml', 'packages/browser-use-seam/cordis.patch.yml', 'packages/browser-interno/cordis.patch.yml', 'packages/web-search/cordis.patch.yml']) {
    const rows = readFileSync(join(root, rel), 'utf8')
    for (const [, name] of rows.matchAll(/name: '([^']+)'/g)) {
      assert.ok(name.startsWith('@martelo/'), `${rel}: row ${name} não é pacote interno`)
    }
  }
})
