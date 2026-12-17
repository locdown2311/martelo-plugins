/**
 * Entrada client do painel (padrão client-ui do dsh): aba "Navegador" no
 * slot `conversation.view`. Config: panelBase/panelToken do canal local
 * que o host (src/index.ts + src/panel.ts) sobe.
 */
import { createElement } from 'react'
import { BrowserPanel } from './BrowserPanel.ts'
import { registerBrowserView } from './register.ts'
import type { ClientConfig } from './register.ts'

export { BrowserPanel }
export type { BrowserPanelProps } from './BrowserPanel.ts'
export type { ClientConfig }

export const inject = ['slots']

export function apply(ctx: Parameters<typeof registerBrowserView>[0], config: Record<string, unknown> = {}): void {
  // Config sincronizada chega como refs { get() } por campo volátil; config
  // crua (teste/manual) também. Nunca espalhar refs sobre defaults.
  const read = (key: string): string | undefined => {
    const value = config?.[key] as { get?: () => unknown } | string | undefined
    const resolved = value && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
    return typeof resolved === 'string' && resolved ? resolved : undefined
  }
  registerBrowserView(ctx, { panelBase: read('panelBase') ?? '', panelToken: read('panelToken') ?? '' }, (props) => createElement(BrowserPanel, { ...props, key: props.session }))
}

// Sem `export default`: o Loader descartaria name/inject (postmortem 0001).
