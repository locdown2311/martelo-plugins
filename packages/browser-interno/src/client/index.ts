/**
 * Entrada client do painel (padrão client-ui do dsh): aba "Navegador" no
 * slot `conversation.view`. Config: panelBase/panelToken do canal local
 * que o host (src/index.ts + src/panel.ts) sobe.
 */
import { BrowserPanel } from './BrowserPanel.tsx'
import { registerBrowserView } from './register.ts'
import type { ClientConfig } from './register.ts'

export { BrowserPanel }
export type { BrowserPanelProps } from './BrowserPanel.tsx'
export type { ClientConfig }

export const name = 'martelo-browser-interno-client'
export const inject = ['slots']

export function apply(ctx: Parameters<typeof registerBrowserView>[0], config: ClientConfig): void {
  registerBrowserView(ctx, config, (props) => BrowserPanel(props))
}

export default apply
