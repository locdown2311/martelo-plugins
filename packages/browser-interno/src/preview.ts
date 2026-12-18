import type { BrowserPage, ScreencastFrame } from './core.ts'

// O protocolo do Desktop exige respostas finitas. Uma captura contínua por
// aba alimenta todas as janelas. Clientes lentos pulam os quadros antigos.
export class LivePreviews {
  private readonly feeds = new Map<BrowserPage, ReturnType<typeof createFeed>>()
  private sequence = 0

  async next(page: BrowserPage, after: number, quality?: number) {
    let feed = this.feeds.get(page)
    if (!feed) {
      feed = createFeed(page, quality, () => ++this.sequence, () => this.feeds.delete(page))
      this.feeds.set(page, feed)
    }
    return feed.next(after)
  }

  async close() {
    await Promise.all([...this.feeds.values()].map(feed => feed.dispose()))
  }
}

function createFeed(page: BrowserPage, quality: number | undefined, sequence: () => number, forget: () => void) {
  const waiting = new Set<() => void>()
  let latest: { data: string; metadata: Pick<ScreencastFrame['metadata'], 'deviceWidth' | 'deviceHeight'> } | undefined
  let serial = 0
  let lastFrame = Date.now()
  let expiry: ReturnType<typeof setTimeout>
  let disposed = false
  let state: Awaited<ReturnType<BrowserPage['state']>> | undefined
  let refreshAt = 0
  const ready = page.startScreencast(frame => {
    latest = frame
    serial = sequence()
    lastFrame = Date.now()
    for (const wake of waiting) wake()
  }, { quality }).catch(() => undefined)

  async function dispose() {
    if (disposed) return
    disposed = true
    forget()
    clearTimeout(expiry)
    for (const wake of waiting) wake()
    const stop = await ready
    await stop?.()
  }

  async function next(after: number) {
    clearTimeout(expiry)
    expiry = setTimeout(() => void dispose().catch(() => {}), 1500)
    expiry.unref()
    if (!state || Date.now() >= refreshAt) {
      state = await page.state()
      refreshAt = Date.now() + 350
    }
    const active = await ready
    if (active && !disposed && (!latest || serial === after)) {
      await new Promise<void>(resolve => {
        const wake = () => {
          clearTimeout(timer)
          waiting.delete(wake)
          resolve()
        }
        const timer = setTimeout(wake, latest ? 200 : 120)
        waiting.add(wake)
      })
    }
    if (disposed) return { ...state, serial, frame: undefined }
    // Inicialização em about:blank, CDP sem screencast ou transmissão travada.
    if (!active || !latest || Date.now() - lastFrame > 2000) {
      const before = serial
      const data = await page.screenshot('jpeg')
      if (before === serial) {
        serial = sequence()
        lastFrame = Date.now()
        latest = { data, metadata: { deviceWidth: state.viewport.width, deviceHeight: state.viewport.height } }
        return { ...state, serial, fallback: !active, frame: latest }
      }
    }
    return { ...state, serial, frame: serial === after ? undefined : latest }
  }
  return { next, dispose }
}
