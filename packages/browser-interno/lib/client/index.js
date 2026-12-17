/**
 * Entrada client do painel (padrão client-ui do dsh): aba "Navegador" no
 * slot `conversation.view`. Config: panelBase/panelToken do canal local
 * que o host (src/index.ts + src/panel.ts) sobe.
 */
import { BrowserPanel } from './BrowserPanel.js'
import { registerBrowserView } from './register.js'
                                                 

export { BrowserPanel }
                                                          
                            

export const name = 'martelo-browser-interno-client'
export const inject = ['slots']

export function apply(ctx                                           , config                        = {})       {
  // Padrões casam com o cordis.patch.yml do bundle; config explícita vence.
  registerBrowserView(ctx, { panelBase: 'http://127.0.0.1:4317', panelToken: 'martelo-local', ...config }, (props) => BrowserPanel(props))
}

// Sem `export default`: o Loader descartaria name/inject (postmortem 0001).
