/**
 * Núcleo do navegador interno, portado do llama-studio (`src/browser.rs`):
 * Chromium/Edge próprio, perfil separado e persistente, controlado pelo
 * protocolo de depuração (CDP) via WebSocket. Sem dependência externa:
 * usa o WebSocket global do Node >= 22.
 *
 * O agente inspeciona/opera a página e o painel ao vivo (screencast +
 * "assumir o mouse" via CDP Input) mostra/despacha em tempo real — ver
 * panel.ts e src/client/.
 */

import { TabRecording, savePng } from './media.ts'
import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join } from 'node:path'

export interface BrowserConfig {
  /** Executável do Chromium/Edge/Chrome; ausente = procurar nos lugares padrão. */
  captureDir?: string
  executablePath?: string
  /** Pasta do perfil persistente (sessão/login sobrevivem). */
  userDataDir?: string
  /** Janela visível (padrão) ou headless. */
  headless?: boolean
  /** Porta de depuração; 0 = efêmera escolhida pelo navegador. */
  port?: number
  /** Timeout por operação CDP (ms). */
  timeoutMs?: number
  idleTimeoutMs?: number
}

export function validateConfig(config: BrowserConfig = {}): Required<Omit<BrowserConfig, 'executablePath'>> & Pick<BrowserConfig, 'executablePath'> {
  if (config.executablePath !== undefined && !/\S/u.test(config.executablePath)) {
    throw new Error('browser-interno: executablePath vazio')
  }
  if (config.port !== undefined && (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535)) {
    throw new Error('browser-interno: port inválida')
  }
  const idleTimeoutMs = config.idleTimeoutMs ?? 300_000
  if (!Number.isInteger(idleTimeoutMs) || idleTimeoutMs < 0 || idleTimeoutMs > 2147483647) {
    throw new Error('browser-interno: idleTimeoutMs inválido')
  }
  return {
    idleTimeoutMs,
    captureDir: config.captureDir ?? join(homedir(), 'Martelo', 'Capturas'),
    executablePath: config.executablePath,
    userDataDir: config.userDataDir ?? join(homedir(), '.martelo', 'browser-interno'),
    headless: config.headless ?? false,
    port: config.port ?? 0,
    timeoutMs: config.timeoutMs ?? 30_000,
  }
}

/** Candidatos padrão de Chromium/Edge/Chrome por sistema. */
export function executableCandidates(os: string = platform()): string[] {
  if (os === 'win32') {
    const roots = [process.env['ProgramFiles'], process.env['ProgramFiles(x86)'], process.env['LOCALAPPDATA']]
      .filter((r): r is string => Boolean(r))
    return roots.flatMap((r) => [
      join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      join(r, 'Chromium', 'Application', 'chrome.exe'),
    ])
  }
  if (os === 'darwin') {
    return [
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ]
  }
  return ['/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
}

export function findExecutable(config: BrowserConfig = {}, exists: (p: string) => boolean = existsSync): string {
  if (config.executablePath) return config.executablePath
  const found = executableCandidates().find(exists)
  if (!found) throw new Error('browser-interno: nenhum Chromium/Edge/Chrome encontrado; configure executablePath')
  return found
}

/** Transporte CDP mínimo (injetável nos testes). */
export interface CdpTransport {
  send(message: string): void
  onMessage(listener: (message: string) => void): void
  close(): void
}

export class CdpClient {
  private nextId = 1
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private readonly listeners = new Map<string, Set<(params: unknown, sessionId?: string) => void>>()

  private readonly transport: CdpTransport
  private readonly timeoutMs: number

  constructor(transport: CdpTransport, timeoutMs = 30_000) {
    this.transport = transport
    this.timeoutMs = timeoutMs
    transport.onMessage((raw) => this.dispatch(raw))
  }

  private dispatch(raw: string): void {
    let msg: { id?: number; method?: string; params?: unknown; result?: unknown; error?: { message?: string }; sessionId?: string }
    try { msg = JSON.parse(raw) } catch { return }
    if (msg.id !== undefined) {
      const entry = this.pending.get(msg.id)
      if (!entry) return
      this.pending.delete(msg.id)
      if (msg.error) entry.reject(new Error(msg.error.message ?? 'erro CDP'))
      else entry.resolve(msg.result)
      return
    }
    if (msg.method) {
      for (const listener of this.listeners.get(msg.method) ?? []) listener(msg.params, msg.sessionId)
    }
  }

  call<T = unknown>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`browser-interno: timeout em ${method}`))
      }, this.timeoutMs)
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v as T) },
        reject: (e) => { clearTimeout(timer); reject(e) },
      })
      this.transport.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  }

  on(method: string, listener: (params: unknown, sessionId?: string) => void): () => void {
    const set = this.listeners.get(method) ?? new Set()
    set.add(listener)
    this.listeners.set(method, set)
    return () => set.delete(listener)
  }

  close(): void {
    for (const entry of this.pending.values()) entry.reject(new Error('browser-interno: conexão fechada'))
    this.pending.clear()
    this.transport.close()
  }
}

export interface PageSnapshot {
  url: string
  title: string
  text: string
  scrollY: number
  viewportHeight: number
  pageHeight: number
  controls: string[]
  links: { text: string; href: string }[]
}

const SNAPSHOT_EXPRESSION = `(() => ({
  url: location.href,
  title: document.title,
  text: (document.body?.innerText ?? '').slice(0, 20000),
  scrollY, viewportHeight: innerHeight, pageHeight: document.documentElement.scrollHeight,
  controls: [...document.querySelectorAll('button,[role=button],[role=menuitem],summary')]
    .filter(e => e.getClientRects().length).slice(0, 100)
    .map(e => (e.innerText || e.getAttribute('aria-label') || e.title || '').trim().slice(0, 100)),
  links: [...document.querySelectorAll('a[href]')].filter(e => e.getClientRects().length).slice(0, 200).map(a => ({ text: (a.textContent ?? '').trim().slice(0, 120), href: a.href })),
}))()`

/** Uma aba/sessão do navegador interno. */
export class BrowserPage {
  private readonly cdp: CdpClient
  readonly targetId: string
  private readonly sessionId: string

  constructor(cdp: CdpClient, targetId: string, sessionId: string) {
    this.cdp = cdp
    this.targetId = targetId
    this.sessionId = sessionId
  }

  private call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return this.cdp.call<T>(method, params, this.sessionId)
  }

  async navigate(url: string): Promise<void> {
    if (!/^https?:\/\//u.test(url)) throw new Error('browser-interno: só URLs http(s)')
    await this.call('Page.enable')
    const result = await this.call<{ errorText?: string }>('Page.navigate', { url })
    if (result.errorText) throw new Error(result.errorText)
  }

  async history(action: string): Promise<void> {
    if (action === 'reload') { await this.call('Page.reload'); return }
    if (action !== 'back' && action !== 'forward') throw new Error('Ação inválida')
    const { entries, currentIndex } = await this.call<{ entries: { id: number }[]; currentIndex: number }>('Page.getNavigationHistory')
    const entry = entries[currentIndex + (action === 'back' ? -1 : 1)]
    if (entry) await this.call('Page.navigateToHistoryEntry', { entryId: entry.id })
  }

  async snapshot(): Promise<PageSnapshot> {
    const result = await this.call<{ result?: { value?: PageSnapshot } }>('Runtime.evaluate', {
      expression: SNAPSHOT_EXPRESSION, returnByValue: true,
    })
    const value = result.result?.value
    if (!value) throw new Error('browser-interno: página sem snapshot (ainda carregando?)')
    return value
  }

  async obstruction(): Promise<string | undefined> {
    const result = await this.call<{ result?: { value?: string } }>('Runtime.evaluate', {
      expression: `(() => {
        for (let e = document.elementFromPoint(innerWidth / 2, innerHeight / 2); e; e = e.parentElement) {
          if (e.matches('dialog,[role=dialog],[aria-modal=true]') || getComputedStyle(e).position === 'fixed') {
            return e.innerText?.trim().slice(0, 260)
          }
        }
      })()`, returnByValue: true,
    })
    return result.result?.value
  }

  private pointer?: { x: number; y: number; action: string; time: number }
  private readonly observers = new Set<() => void>()

  get cursor() {
    if (!this.pointer) return null
    const age = Date.now() - this.pointer.time
    if (age > 3500) return null
    return { ...this.pointer, pulse: this.pointer.action === 'click' && age < 650 }
  }

  onCursor(listener: () => void): () => void {
    this.observers.add(listener)
    return () => { this.observers.delete(listener) }
  }

  private mark(x: number, y: number, action: string): void {
    this.pointer = { x, y, action, time: Date.now() }
    for (const listener of this.observers) listener()
  }

  private async locate(target: string, reveal: boolean): Promise<{ x: number; y: number } | undefined> {
    const expression = `(() => {
      const q = ${JSON.stringify(target.trim())}
      if (!q) return
      const visible = e => e.getClientRects().length && !e.matches(':disabled,[aria-disabled=true]') &&
        e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      const norm = s => s.trim().toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g, '')
      let candidates = []
      try { candidates = [...document.querySelectorAll(q)].filter(visible) } catch {}
      if (!candidates.length) {
        const name = norm(q)
        const pool = [...document.querySelectorAll('a,button,[role=button],[role=menuitem],[role=tab],summary,input[type=submit]')].filter(visible)
        const names = e => [e.innerText, e.getAttribute('aria-label'), e.title, e.value].filter(Boolean).map(norm)
        candidates = pool.filter(e => names(e).includes(name))
        if (!candidates.length) candidates = pool.filter(e => e.hash && norm(e.hash.slice(1)) === name)
        if (!candidates.length) candidates = pool.filter(e => names(e).some(n => n.includes(name)))
      }
      const hit = e => {
        const r = e.getBoundingClientRect()
        const x = Math.round((Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2)
        const y = Math.round((Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2)
        if (x >= 0 && x < innerWidth && y >= 0 && y < innerHeight && e.contains(document.elementFromPoint(x,y))) return { x, y }
      }
      for (const el of candidates) {
        const point = hit(el)
        if (point) return point
      }
      if (${reveal} && candidates.length) {
        const box = candidates[0].getBoundingClientRect()
        if (box.top >= 0 && box.bottom <= innerHeight) return
        candidates[0].scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
        return hit(candidates[0])
      }
    })()`
    const result = await this.call<{ result?: { value?: { x: number; y: number } } }>('Runtime.evaluate', {
      expression, returnByValue: true,
    })
    return result.result?.value
  }

  /** O cursor do painel segue as posições realmente enviadas ao Chrome. */
  async click(target: string): Promise<boolean> { return this.point(target, true) }

  async point(target: string, click: boolean, allowed: () => boolean = () => true): Promise<boolean> {
    const guard = () => { if (!allowed()) throw new Error('Movimento interrompido pelo usuário') }
    for (let attempt = 0; attempt < 6; attempt++) {
      guard()
      const end = await this.locate(target, true)
      if (!end) { await new Promise(r => setTimeout(r, 150)); continue }
      const start = this.cursor ?? { x: 640, y: 400 }
      const steps = Math.min(16, Math.max(1, Math.ceil(Math.hypot(end.x - start.x, end.y - start.y) / 32)))
      for (let i = 1; i <= steps; i++) {
        guard()
        const t = (1 - Math.cos(Math.PI * i / steps)) / 2
        const x = Math.round(start.x + t * (end.x - start.x))
        const y = Math.round(start.y + t * (end.y - start.y))
        await this.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
        this.mark(x, y, 'move')
        await new Promise(r => setTimeout(r, 22))
      }
      const current = await this.locate(target, false)
      if (!current || current.x !== end.x || current.y !== end.y) continue
      guard()
      if (click) {
        await this.dispatchMouse(end)
        this.mark(end.x, end.y, 'click')
      }
      return true
    }
    return false
  }

  async scroll(deltaY: number): Promise<{ scrollY: number; viewportHeight: number; pageHeight: number }> {
    if (!Number.isFinite(deltaY)) throw new Error('Informe deltaY em pixels')
    const { viewport } = await this.state()
    const x = Math.round(viewport.width / 2)
    const y = Math.round(viewport.height / 2)
    await this.dispatchWheel(x, y, 0, deltaY)
    this.mark(x, y, 'scroll')
    return this.position()
  }

  async position(): Promise<{ scrollY: number; viewportHeight: number; pageHeight: number }> {
    const result = await this.call<{ result: { value: { scrollY: number; viewportHeight: number; pageHeight: number } } }>('Runtime.evaluate', {
      expression: `new Promise(resolve => {
        let last = scrollY, stable = 0, elapsed = 0
        const timer = setInterval(() => {
          stable = scrollY === last ? stable + 1 : 0
          last = scrollY
          if (stable >= 4 || ++elapsed >= 45) {
            clearInterval(timer)
            resolve({ scrollY, viewportHeight: innerHeight, pageHeight: document.documentElement.scrollHeight })
          }
        }, 40)
      })`, awaitPromise: true, returnByValue: true,
    })
    return result.result.value
  }

  /** Digita num campo (seletor CSS) disparando input/change. */
  async type(selector: string, text: string): Promise<boolean> {
    const expression = `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.focus();
      el.value = ${JSON.stringify(text)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`
    const result = await this.call<{ result?: { value?: boolean } }>('Runtime.evaluate', {
      expression, returnByValue: true,
    })
    return result.result?.value === true
  }

  /** Estado atual da aba para o painel (URL/título/viewport). */
  async state(): Promise<{ url: string; title: string; viewport: { width: number; height: number } }> {
    const result = await this.call<{ result?: { value?: { url: string; title: string; viewport: { width: number; height: number } } } }>(
      'Runtime.evaluate',
      { expression: '({ url: location.href, title: document.title, viewport: { width: innerWidth, height: innerHeight } })', returnByValue: true },
    )
    return result.result?.value ?? { url: 'about:blank', title: '', viewport: { width: 1280, height: 800 } }
  }

  /**
   * Screencast ao vivo (CDP Page.startScreencast): cada frame JPEG base64 é
   * entregue ao ouvinte e confirmado com Page.screencastFrameAck, sem o que
   * o Chromium para de mandar frames. Retorna a função de parar.
   */
  private readonly subscribers = new Set<(frame: ScreencastFrame) => void>()
  private cast?: Promise<() => Promise<void>>

  async startScreencast(onFrame: (frame: ScreencastFrame) => void, options: ScreencastOptions = {}) {
    const listener = (frame: ScreencastFrame) => onFrame(frame)
    this.subscribers.add(listener)
    const cast = this.cast ??= this.openCast(options)
    let stop: () => Promise<void>
    try { stop = await cast }
    catch (error) {
      this.subscribers.delete(listener)
      if (this.cast === cast) this.cast = undefined
      throw error
    }
    return async () => {
      if (!this.subscribers.delete(listener) || this.subscribers.size) return
      this.cast = undefined
      await stop()
    }
  }

  private async openCast(
    options: ScreencastOptions,
  ): Promise<() => Promise<void>> {
    await this.call('Page.enable')
    const off = this.cdp.on('Page.screencastFrame', (params, sessionId) => {
      if (sessionId !== this.sessionId) return
      const frame = parseScreencastFrame(params)
      if (!frame) return
      void this.call('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => undefined)
      for (const receive of this.subscribers) receive(frame)
    })
    await this.call('Page.startScreencast', {
      format: 'jpeg',
      quality: options.quality ?? 70,
      maxWidth: options.maxWidth ?? 1600,
      maxHeight: options.maxHeight ?? 1200,
      everyNthFrame: options.everyNthFrame ?? 1,
    }).catch(error => { off(); throw error })
    return async () => {
      off()
      await this.call('Page.stopScreencast').catch(() => undefined)
    }
  }

  /** "Assumir o mouse": clique do usuário despachado via CDP Input. */
  async dispatchMouse(input: MouseInput): Promise<void> {
    for (const params of mouseToCdp(input)) await this.call('Input.dispatchMouseEvent', params)
  }

  /** Tecla/texto do usuário via CDP Input (digitar, Enter, atalhos). */
  async dispatchKey(input: KeyInput): Promise<void> {
    for (const params of keyToCdp(input)) await this.call('Input.dispatchKeyEvent', params)
  }

  /** Rola a página (roda do mouse do painel). */
  async dispatchWheel(x: number, y: number, deltaX: number, deltaY: number): Promise<void> {
    await this.call('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY })
  }

  async png(fullPage: boolean): Promise<string> {
    await this.position()
    if (!fullPage) return this.screenshot()
    const { cssContentSize: size } = await this.call<{ cssContentSize: { width: number; height: number } }>('Page.getLayoutMetrics')
    if (size.width * size.height > 50000000 || size.height > 32000 || size.width > 32000) throw new Error('Página muito grande. Capture por seções usando browser_scroll.')
    const result = await this.call<{ data: string }>('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: size.width, height: size.height, scale: 1 },
    })
    return result.data
  }

  /** Screenshot PNG em base64. */
  async screenshot(format: "png" | "jpeg" | "webp" = "png"): Promise<string> {
    const result = await this.call<{ data?: string }>('Page.captureScreenshot', { format, optimizeForSpeed: true, ...(format !== 'png' ? { quality: 75 } : {}) })
    if (!result.data) throw new Error('browser-interno: screenshot vazio')
    return result.data
  }
}

/** Navegador interno: processo Chromium + perfil persistente + abas por chave. */
export class InternalBrowser {
  private readonly recordings = new Map<string, TabRecording>()
  private readonly startingRecordings = new Set<string>()

  recording(key: string) { return this.recordings.get(key)?.status }

  async capture(key: string, fullPage = false) {
    const page = await this.page(key)
    const data = await page.png(fullPage)
    return { path: savePng(this.config.captureDir, data), fullPage }
  }

  async record(key: string, action: string, fromAgent = false) {
    const current = this.recordings.get(key)
    if (this.startingRecordings.has(key)) throw new Error('Gravação iniciando')
    if (action === 'stop' && current) { this.touch(key); return current.stop() }
    if (action === 'status') return current?.status ?? { recording: false }
    if (action !== 'start') throw new Error('Nenhuma gravação ativa')
    if (current?.status.recording) return current.status
    this.startingRecordings.add(key)
    try {
      if (current) await current.stop()
      const page = await this.page(key)
      const first = await page.screenshot('webp')
      if (fromAgent && this.manual.has(key)) throw new Error('Controle manual ativo')
      if (this.pages.get(key) !== page) throw new Error('Aba fechada')
      const rec = new TabRecording(this.config.captureDir, first, () => page.screenshot('webp'))
      this.recordings.set(key, rec)
      return rec.status
    } finally { this.startingRecordings.delete(key) }
  }

  readonly manual = new Set<string>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly busy = new Map<string, number>()
  private stopping?: Promise<void>

  // Consultas do painel nunca abrem abas nem renovam o prazo.
  peek(key: string) { return this.pages.get(key) }

  touch(key: string) {
    const delay = this.config.idleTimeoutMs
    if (!delay || !this.pages.has(key)) return
    clearTimeout(this.timers.get(key))
    const timer = setTimeout(() => {
      if (this.timers.get(key) !== timer) return
      if (this.manual.has(key) || this.busy.has(key) || this.startingRecordings.has(key) || this.recording(key)?.recording) {
        this.touch(key)
        return
      }
      void this.closePage(key).catch(() => this.touch(key))
    }, delay)
    timer.unref()
    this.timers.set(key, timer)
  }

  async during<T>(key: string, run: () => Promise<T>): Promise<T> {
    this.busy.set(key, (this.busy.get(key) ?? 0) + 1)
    try { return await run() }
    finally {
      const left = this.busy.get(key)! - 1
      if (left) this.busy.set(key, left)
      else this.busy.delete(key)
      this.touch(key)
    }
  }

  private starting?: Promise<void>
  private readonly opening = new Map<string, Promise<BrowserPage>>()
  private process: ChildProcess | undefined
  private cdp: CdpClient | undefined
  private readonly pages = new Map<string, BrowserPage>()
  private readonly config: ReturnType<typeof validateConfig>

  constructor(config: BrowserConfig = {}) {
    this.config = validateConfig(config)
  }

  get running(): boolean { return this.cdp !== undefined }

  async start(): Promise<void> {
    if (this.stopping) await this.stopping
    if (this.cdp) return
    this.starting ??= this.launch().finally(() => { this.starting = undefined })
    await this.starting
  }

  private async launch(): Promise<void> {
    const executable = findExecutable(this.config)
    mkdirSync(this.config.userDataDir, { recursive: true })
    const args = [
      `--remote-debugging-port=${this.config.port}`,
      `--user-data-dir=${this.config.userDataDir}`,
      '--window-size=1280,800', '--no-first-run', '--no-default-browser-check',
      ...(this.config.headless ? ['--headless=new'] : []),
      'about:blank',
    ]
    this.process = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    const wsUrl = await this.waitForDevToolsUrl().catch((error) => { this.process?.kill(); this.process = undefined; throw error })
    const socket = new WebSocket(wsUrl)
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true })
      socket.addEventListener('error', () => reject(new Error('browser-interno: falha ao conectar no CDP')), { once: true })
    })
    socket.addEventListener('close', () => {
      if (this.cdp !== client) return
      for (const rec of this.recordings.values()) void rec.stop()
      this.clearPages()
      this.cdp = undefined
      client.close()
    })
    const client = this.cdp = new CdpClient({
      send: (m) => socket.send(m),
      onMessage: (listener) => socket.addEventListener('message', (e) => listener(String(e.data))),
      close: () => socket.close(),
    }, this.config.timeoutMs)
  }

  private waitForDevToolsUrl(): Promise<string> {
    const proc = this.process as ChildProcess
    return new Promise((resolve, reject) => {
      let buffer = ''
      const timer = setTimeout(() => reject(new Error('browser-interno: navegador não abriu a porta de depuração')), this.config.timeoutMs)
      const onData = (chunk: Buffer) => {
        buffer += chunk.toString()
        const match = buffer.match(/DevTools listening on (ws:\/\/\S+)/u)
        if (match) {
          clearTimeout(timer)
          proc.stderr?.off('data', onData)
          proc.stdout?.off('data', onData)
          resolve(match[1])
        }
      }
      proc.stderr?.on('data', onData)
      proc.stdout?.on('data', onData)
      // Sem listener de 'error', spawn ENOENT derruba o processo do host.
      proc.once('error', (error) => { clearTimeout(timer); reject(new Error(`browser-interno: falha ao lançar o navegador (${error.message}); configure executablePath`)) })
      proc.once('exit', (code) => { clearTimeout(timer); reject(new Error(`browser-interno: navegador saiu (código ${code})`)) })
    })
  }

  /** Aba da sessão (cria na primeira vez; cada conversa tem a sua, como no Studio). */
  async page(sessionKey = 'default'): Promise<BrowserPage> {
    await this.start()
    if (this.stopping) await this.start()
    const existing = this.pages.get(sessionKey)
    if (existing) { this.touch(sessionKey); return existing }
    let pending = this.opening.get(sessionKey)
    if (!pending) {
      pending = this.openPage(sessionKey).finally(() => this.opening.delete(sessionKey))
      this.opening.set(sessionKey, pending)
    }
    return pending
  }

  private async openPage(sessionKey: string): Promise<BrowserPage> {
    const cdp = this.cdp as CdpClient
    // Em headless o Chrome pode suspender a captura de abas em segundo plano.
    // Uma janela invisível por conversa mantém cada superfície renderizável.
    const { targetId } = await cdp.call<{ targetId: string }>('Target.createTarget', { url: 'about:blank', newWindow: this.config.headless })
    const { sessionId } = await cdp.call<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true })
    const page = new BrowserPage(cdp, targetId, sessionId)
    await cdp.call('Emulation.setDeviceMetricsOverride', {
      width: 1280, height: 800, deviceScaleFactor: 1, mobile: false,
    }, sessionId)
    this.pages.set(sessionKey, page)
    this.touch(sessionKey)
    return page
  }

  async closePage(sessionKey = 'default'): Promise<void> {
    const pending = this.opening.get(sessionKey)
    if (pending) await pending.catch(() => undefined)
    const page = this.pages.get(sessionKey)
    this.manual.delete(sessionKey)
    if (!page || !this.cdp) return
    const rec = this.recordings.get(sessionKey)
    if (rec?.status.recording) await rec.stop()
    if (this.pages.get(sessionKey) !== page) return
    clearTimeout(this.timers.get(sessionKey))
    this.timers.delete(sessionKey)
    this.recordings.delete(sessionKey)
    this.pages.delete(sessionKey)
    const client = this.cdp
    await client.call('Target.closeTarget', { targetId: page.targetId }).catch(() => undefined)
    if (client === this.cdp && !this.pages.size && !this.opening.size) await this.close()
  }

  private clearPages() {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    this.recordings.clear()
    this.manual.clear()
    this.pages.clear()
  }

  close(): Promise<void> {
    return this.stopping ??= this.shutdown().finally(() => { this.stopping = undefined })
  }

  private async shutdown() {
    await Promise.allSettled([this.starting, ...this.opening.values()])
    await Promise.allSettled([...this.recordings.values()].map(rec => rec.stop()))
    this.clearPages()
    const client = this.cdp
    const proc = this.process
    this.cdp = undefined
    this.process = undefined
    // Deixe o Chromium salvar o perfil antes de recorrer à finalização forçada.
    if (proc && proc.exitCode === null && proc.signalCode === null) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => { proc.kill(); resolve() }, 3000)
        proc.once('exit', () => { clearTimeout(timer); resolve() })
        void client?.call('Browser.close').catch(() => undefined)
      })
    }
    client?.close()
  }
}

export interface ScreencastOptions {
  quality?: number
  maxWidth?: number
  maxHeight?: number
  everyNthFrame?: number
}

export interface ScreencastFrame {
  /** JPEG em base64, pronto para <img src="data:image/jpeg;base64,...">. */
  data: string
  sessionId: number
  metadata: {
    offsetTop: number
    pageScaleFactor: number
    deviceWidth: number
    deviceHeight: number
    scrollOffsetX: number
    scrollOffsetY: number
    timestamp?: number
  }
}

/** Valida/normaliza um evento Page.screencastFrame do CDP. */
export function parseScreencastFrame(params: unknown): ScreencastFrame | undefined {
  const p = params as { data?: unknown; sessionId?: unknown; metadata?: Record<string, unknown> }
  if (typeof p?.data !== 'string' || typeof p.sessionId !== 'number') return undefined
  const m = p.metadata ?? {}
  const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
  return {
    data: p.data,
    sessionId: p.sessionId,
    metadata: {
      offsetTop: num(m['offsetTop'], 0),
      pageScaleFactor: num(m['pageScaleFactor'], 1),
      deviceWidth: num(m['deviceWidth'], 0),
      deviceHeight: num(m['deviceHeight'], 0),
      scrollOffsetX: num(m['scrollOffsetX'], 0),
      scrollOffsetY: num(m['scrollOffsetY'], 0),
      ...(typeof m['timestamp'] === 'number' ? { timestamp: m['timestamp'] } : {}),
    },
  }
}

export interface MouseInput {
  /** Coordenadas no espaço da página (CSS px), já convertidas do painel. */
  x: number
  y: number
  button?: 'left' | 'middle' | 'right'
  clickCount?: number
  modifiers?: number
}

/** Clique do painel → sequência CDP Input (mover, apertar, soltar). */
export function mouseToCdp(input: MouseInput): Record<string, unknown>[] {
  const button = input.button ?? 'left'
  const base = { x: input.x, y: input.y, modifiers: input.modifiers ?? 0 }
  return [
    { type: 'mouseMoved', ...base },
    { type: 'mousePressed', ...base, button, clickCount: input.clickCount ?? 1 },
    { type: 'mouseReleased', ...base, button, clickCount: input.clickCount ?? 1 },
  ]
}

/**
 * Converte clique no <img> do painel (que pode estar reduzido/letterboxed)
 * para coordenadas da página, usando o tamanho do dispositivo do frame.
 */
export function panelPointToPage(
  point: { offsetX: number; offsetY: number },
  rendered: { width: number; height: number },
  device: { width: number; height: number },
): { x: number; y: number } {
  const scale = Math.min(rendered.width / device.width, rendered.height / device.height)
  const drawnWidth = device.width * scale
  const drawnHeight = device.height * scale
  const padX = (rendered.width - drawnWidth) / 2
  const padY = (rendered.height - drawnHeight) / 2
  return {
    x: Math.round(Math.min(Math.max((point.offsetX - padX) / scale, 0), device.width)),
    y: Math.round(Math.min(Math.max((point.offsetY - padY) / scale, 0), device.height)),
  }
}

export interface KeyInput {
  key: string
  code?: string
  text?: string
  modifiers?: number
}

/** Tecla do painel → CDP Input (keyDown/keyUp; texto imprimível vai junto). */
export function keyToCdp(input: KeyInput): Record<string, unknown>[] {
  const base = {
    key: input.key,
    windowsVirtualKeyCode: ({
      Backspace: 8, Tab: 9, Enter: 13, Escape: 27, ArrowLeft: 37,
      ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46,
    } as Record<string, number>)[input.key] ?? (input.key.length === 1 ? input.key.toUpperCase().charCodeAt(0) : 0),
    ...(input.code ? { code: input.code } : {}),
    modifiers: input.modifiers ?? 0,
    ...(input.text ? { text: input.text, unmodifiedText: input.text } : {}),
  }
  return [
    { type: input.text ? 'keyDown' : 'rawKeyDown', ...base },
    { type: 'keyUp', ...base },
  ]
}

/** Modificadores do CDP a partir das flags de um evento do painel. */
export function modifiersOf(flags: { alt?: boolean; ctrl?: boolean; meta?: boolean; shift?: boolean }): number {
  return (flags.alt ? 1 : 0) | (flags.ctrl ? 2 : 0) | (flags.meta ? 4 : 0) | (flags.shift ? 8 : 0)
}
