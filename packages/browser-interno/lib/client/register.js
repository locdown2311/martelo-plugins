/**
 * Entrada client do painel (padrão client-ui do dsh): contribui uma aba
 * "Navegador" ao slot `conversation.view`, como o client-ui-stats faz com
 * Statistics. O host é o plugin principal (src/index.ts), que sobe o canal
 * local do painel; aqui só registramos a vista com a config do canal.
 *
 * Config (linha do plugin client na composição):
 *   panelBase: http://127.0.0.1:<panelPort do host>
 *   panelToken: <token do host>
 */

                               
                   
                    
                  
                
 

                         
          
                                                          
                                                     
   
                                                                         
                        
 

/** Registra a aba no slot; `component` é o BrowserPanel (React) no client real. */
export function registerBrowserView(
  ctx               ,
  config              ,
  component                                                                                ,
)       {
  if (!config?.panelBase || !config?.panelToken) {
    throw new Error('browser-interno client: configure panelBase e panelToken (canal local do host)')
  }
  ctx.slots.inject('conversation.view', () => ctx.slots.register({
    name: 'conversation.view',
    id: 'martelo-browser',
    order: config.order ?? 45,
    label: () => 'Navegador',
    component: () => component({
      panelBase: config.panelBase,
      panelToken: config.panelToken,
      session: config.session ?? 'default',
    }),
  }))
}
