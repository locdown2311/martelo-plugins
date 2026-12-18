// Gera lib/ (JS puro) a partir de src/ (TS erasable) sem dependências:
// strip de tipos do Node + imports .ts -> .js. O lib/ é commitado para o
// dsh carregar direto do Git, sem build na máquina do usuário.
import { stripTypeScriptTypes } from 'node:module'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
for (const pkg of ['llm-key-rotation', 'browser-use-seam', 'browser-interno', 'web-search']) {
  const src = join(root, 'packages', pkg, 'src')
  const lib = join(root, 'packages', pkg, 'lib')
  rmSync(lib, { recursive: true, force: true })
  for (const file of readdirSync(src, { recursive: true })) {
    if (!String(file).endsWith('.ts')) continue
    // src/client vira lib/client.js (bundle __ModuleLoader__) abaixo, não ESM solto.
    if (pkg === 'browser-interno' && String(file).replaceAll('\\', '/').startsWith('client/')) continue
    const code = readFileSync(join(src, file), 'utf8')
    const js = stripTypeScriptTypes(code).replace(/(from\s+['"][^'"]+)\.ts(['"])/g, '$1.js$2')
    const out = join(lib, relative(src, join(src, file)).replace(/\.ts$/, '.js'))
    mkdirSync(dirname(out), { recursive: true })
    const trim = pkg === 'web-search' || pkg === 'browser-interno' || (pkg === 'llm-key-rotation' && file !== 'core.ts')
    writeFileSync(out, trim ? js.replace(/[ \t]+$/gm, '') : js)
  }
  console.log(`lib gerado: packages/${pkg}/lib`)
}

// Client do navegador: o client-modules do dsh serve lib/client.js e exige
// registro via window.__ModuleLoader__.load({ id, factory }) — arquivo ESM
// solto "loaded without registering" (erro real 17/12/2026). Formato oficial:
// packages/client/tsdown.client.ts + fixture demo-composer-shortcuts/client.js
// do fork. Empacotamos painel+registro num factory só; react vem do require
// injetado (baseline da tabela de módulos, PLATFORM_MODULES).
{
  const clientSrc = join(root, 'packages/browser-interno/src/client')
  const strip = (file) => stripTypeScriptTypes(readFileSync(join(clientSrc, file), 'utf8'))
  const panel = strip('BrowserPanel.ts')
    .replace(/^import \{ createElement as h, useEffect, useRef, useState \} from 'react'$/m,
      "const { createElement: h, useEffect, useRef, useState } = require('react')")
    .replace(/^export function BrowserPanel/m, 'function BrowserPanel')
  const register = strip('register.ts').replace(/^export function registerBrowserView/m, 'function registerBrowserView')
  for (const [label, code] of [['BrowserPanel', panel], ['register', register]]) {
    if (/^(import|export)\s/m.test(code)) throw new Error(`client bundle: ${label} ainda tem import/export ESM`)
  }
  const bundle = `// Gerado por scripts/build.mjs — não editar. Registro no formato do
// client-modules do dsh: __ModuleLoader__.load({ id, factory(require) }).
window.__ModuleLoader__.load({
  id: '@martelo/dsh-browser-interno',
  factory(require) {
${panel}
${register}
    return {
      inject: ['slots'],
      BrowserPanel,
      apply(ctx, config = {}) {
        const read = (key) => {
          const value = config?.[key]
          const resolved = value && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
          return typeof resolved === 'string' && resolved ? resolved : undefined
        }
        registerBrowserView(ctx, { panelBase: read('panelBase') ?? '', panelToken: read('panelToken') ?? '' }, (props) => h(BrowserPanel, { ...props, key: props.session }))
      },
    }
  },
})
`
  writeFileSync(join(root, 'packages/browser-interno/lib/client.js'), bundle.replace(/[ \t]+$/gm, ''))
  console.log('client bundle gerado: packages/browser-interno/lib/client.js')
}
