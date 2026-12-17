/**
 * Costura `ctx.browserUse` vendorizada: registro exclusivo de provedor
 * nomeado para a capacidade browser-use.
 *
 * Por que vendorizada: a versão publicada de `@deepseek-ai/dsh-browser-use`
 * no registro (0.1.6-alpha.1) é incompatível com o DSH 0.3.0-rc.3, e o
 * perfil web padrão não monta a costura — sem ela o provedor fica pending
 * eterno. Esta é uma implementação própria mínima do mesmo contrato
 * (lido em `packages/browser-use` do DeepSeek Harness, licença MIT),
 * sem nenhuma dependência externa: o serviço é registrado com
 * `ctx.provide`, como os demais plugins deste repo.
 * @module @martelo/dsh-browser-use-seam
 */

export const name = 'browser-use'
export const inject           = []

/** Registro exclusivo: um único provedor por vez, liberado no dispose. */
export class BrowserUseRegistry {
          registration                    
                   effect                         

  constructor(ctx               ) {
    this.effect = ctx.effect.bind(ctx)
  }

  /** Nome do provedor registrado, inclusive enquanto fecha recursos. */
  get providerName()                     {
    return this.registration
  }

  /**
   * Reserva o único slot de provedor até o dispose da contribuição.
   * Segundo registro falha mesmo repetindo o nome atual. O provedor deve
   * parar suas ferramentas e aguardar o trabalho próprio antes de liberar.
   * @param providerName - nome do provedor, usado em diagnósticos.
   * @returns o disposer de efeito deste registro exato.
   */
  register(providerName        )                      {
    if (this.registration !== undefined) {
      throw new Error(`browser use provider "${this.registration}" is already registered`)
    }
    const dispose = this.effect(() => {
      this.registration = providerName
      return () => {
        this.registration = undefined
      }
    }, 'browserUse.register()')
    return async () => {
      if (typeof dispose === 'function') await dispose()
      else this.registration = undefined
    }
  }
}

                         
                                                                         
                                                    
                        
 

export function apply(ctx               )       {
  const registry = new BrowserUseRegistry(ctx)
  if (typeof ctx.provide === 'function') {
    const dispose = ctx.provide('browserUse', registry)
    ctx.effect(() => dispose, 'browserUse.provide')
  } else {
    // Host sem ctx.provide (testes simples): atribuição direta.
    ctx['browserUse'] = registry
  }
}
