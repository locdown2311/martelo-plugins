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

export interface ClientConfig {
  panelBase?: string
  panelToken?: string
  session?: string
  order?: number
}

interface ClientContext {
  slots: {
    inject(slot: string, register: () => unknown): unknown
    register(entry: Record<string, unknown>, component: unknown): unknown
  }
  effect(fn: () => (() => void) | Promise<void>, label?: string): unknown
  [key: string]: unknown
}

/** Registra a aba no slot; `component` é o BrowserPanel (React) no client real. */
export function registerBrowserView(
  ctx: ClientContext,
  config: ClientConfig,
  component: (props: { panelBase: string; panelToken: string; session: string }) => unknown,
): void {
  // Componente é o 2º argumento do register (ui-renderer registry), não
  // dentro das options. panelBase vazio = mesma origem (rota do webServer).
  ctx.slots.inject('conversation.view', () => ctx.slots.register({
    name: 'conversation.view',
    id: 'martelo-browser',
    order: config.order ?? 45,
    label: () => 'Navegador',
    inject: (sessionId: string) => ({ browserSession: sessionId }),
  }, ({ browserSession }: { browserSession?: string } = {}) => component({
    panelBase: config.panelBase ?? '',
    panelToken: config.panelToken ?? '',
    session: browserSession ?? config.session ?? 'default',
  })))
}
