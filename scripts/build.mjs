// Gera lib/ (JS puro) a partir de src/ (TS erasable) sem dependências:
// strip de tipos do Node + imports .ts -> .js. O lib/ é commitado para o
// dsh carregar direto do Git, sem build na máquina do usuário.
import { stripTypeScriptTypes } from 'node:module'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
for (const pkg of ['llm-key-rotation', 'browser-use-seam', 'browser-interno']) {
  const src = join(root, 'packages', pkg, 'src')
  const lib = join(root, 'packages', pkg, 'lib')
  rmSync(lib, { recursive: true, force: true })
  for (const file of readdirSync(src, { recursive: true })) {
    if (!String(file).endsWith('.ts')) continue
    const code = readFileSync(join(src, file), 'utf8')
    const js = stripTypeScriptTypes(code).replace(/(from\s+['"][^'"]+)\.ts(['"])/g, '$1.js$2')
    const out = join(lib, relative(src, join(src, file)).replace(/\.ts$/, '.js'))
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, js)
  }
  console.log(`lib gerado: packages/${pkg}/lib`)
}
