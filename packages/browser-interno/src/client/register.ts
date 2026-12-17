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
  if (typeof document !== 'undefined' && typeof ctx.effect === 'function') {
    ctx.effect(installConversationTabs, 'martelo: abas retráteis')
  }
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

// A barra é do host. Só decoramos a estrutura conhecida enquanto o plugin
// está ativo, sem substituir seus botões, eventos ou a seleção da conversa.
function installConversationTabs() {
  const selector = '[data-conversation-tabs][role="tablist"]'
  const rows = new Map<HTMLElement, () => void>()
  const style = document.createElement('style')
  style.textContent = `
    [data-martelo-header]:has(> [data-martelo-tabs="folded"]) { min-height: 0; }
    [data-martelo-header] > [data-martelo-tabs] {
      padding-inline-end: 32px;
      -webkit-app-region: no-drag;
    }
    [data-martelo-header] > [data-martelo-tabs="folded"] {
      height: 12px; min-height: 0; margin-top: 0; overflow: hidden;
      cursor: pointer; touch-action: manipulation;
    }
    [data-martelo-tabs="folded"] > * { opacity: 0; pointer-events: none; }
    [data-martelo-tabs="folded"]::after {
      content: ""; position: absolute; left: 50%; top: 4px;
      width: 46px; height: 3px; transform: translateX(-50%);
      background: #659cf5; border-radius: 8px; pointer-events: none;
    }
    [data-martelo-tabs] > .martelo-tab-pin {
      position: absolute; inset-inline-end: 0; top: -6px;
      border: 0; border-radius: 6px; background: transparent; color: inherit;
      width: 26px; height: 26px; display: grid; place-items: center; cursor: pointer;
    }
    .martelo-tab-pin:hover, .martelo-tab-pin[aria-pressed="true"] {
      background: #659cf51c; color: #659cf5;
    }
    @media (prefers-reduced-motion: no-preference) {
      [data-martelo-tabs="open"] > * { animation: martelo-tabs-in 130ms ease-out; }
      @keyframes martelo-tabs-in { from { opacity: 0; transform: translateY(-3px); } }
    }
  `
  document.head.append(style)
  const attach = (row: HTMLElement, header: HTMLElement) => {
    const pin = document.createElement('button')
    pin.type = 'button'
    pin.className = 'martelo-tab-pin'
    pin.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h10l-1 2v5l3 4v1H5v-1l3-4V5zM12 15v7"/></svg>'
    let timer: ReturnType<typeof setTimeout>
    let pinned = false
    const show = () => {
      clearTimeout(timer)
      row.dataset.marteloTabs = 'open'
    }
    const schedule = () => {
      clearTimeout(timer)
      if (pinned) return
      timer = setTimeout(() => {
        if (row.matches(':hover') || row.querySelector(':focus-visible, [aria-expanded="true"]')) {
          schedule()
          return
        }
        row.dataset.marteloTabs = 'folded'
      }, 3000)
    }
    const toggle = () => {
      pin.title = pinned ? 'Desafixar abas da conversa' : 'Fixar abas da conversa'
      pin.setAttribute('aria-label', pin.title)
      pin.setAttribute('aria-pressed', String(pinned))
      show()
      schedule()
    }
    pin.onclick = () => { pinned = !pinned; toggle() }
    header.dataset.marteloHeader = ''
    row.append(pin)
    toggle()
    const reveal = () => { show(); schedule() }
    row.addEventListener('pointerenter', reveal)
    row.addEventListener('pointerdown', reveal)
    row.addEventListener('pointerleave', schedule)
    row.addEventListener('focusin', reveal)
    row.addEventListener('focusout', schedule)
    rows.set(row, () => {
      clearTimeout(timer)
      row.removeEventListener('pointerenter', reveal)
      row.removeEventListener('pointerdown', reveal)
      row.removeEventListener('pointerleave', schedule)
      row.removeEventListener('focusin', reveal)
      row.removeEventListener('focusout', schedule)
      pin.remove()
      delete row.dataset.marteloTabs
      delete header.dataset.marteloHeader
    })
  }
  const refresh = () => {
    for (const [row, dispose] of rows) {
      if (row.isConnected && row.querySelector(':scope > ' + selector)) continue
      dispose()
      rows.delete(row)
    }
    for (const tabs of document.querySelectorAll(selector)) {
      const row = tabs.parentElement
      const header = row?.parentElement
      if (!row || !header || rows.has(row) || !header.querySelector('[data-conversation-header-corner]')) continue
      attach(row, header)
    }
  }
  // Não percorrer o documento a cada token da resposta.
  const observer = new MutationObserver(changes => {
    if (Array.from(rows.keys()).some(row => !row.isConnected || !row.querySelector(selector)) ||
        changes.some(change => Array.from(change.addedNodes).some(node =>
          node instanceof Element && (node.matches(selector) || node.querySelector(selector))))) refresh()
  })
  observer.observe(document.body, { childList: true, subtree: true })
  refresh()
  return () => {
    observer.disconnect()
    for (const dispose of rows.values()) dispose()
    rows.clear()
    style.remove()
  }
}
