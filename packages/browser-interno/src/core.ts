/**
 * Núcleo do navegador interno, portado do llama-studio (`src/browser.rs`):
 * Chromium/Edge próprio, perfil separado e persistente, controlado pelo
 * protocolo de depuração (CDP) via WebSocket. Sem dependência externa:
 * usa o WebSocket global do Node >= 22.
 *
 * O agente inspeciona/opera a página; a parte visual (painel ao vivo,
 * "assumir o mouse") é o próximo passo — ver README.
 */

import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join } from 'node:path'

export interface BrowserConfig {
  /** Executável do Chromium/Edge/Chrome; ausente = procurar nos lugares padrão. */
  executablePath?: string
  /** Pasta do perfil persistente (sessão/login sobrevivem). */
  userDataDir?: string
  /** Janela visível (padrão) ou headless. */
  headless?: boolean
  /** Porta de depuração; 0 = efêmera escolhida pelo navegador. */
  port?: number
  /** Timeout por operação CDP (ms). */
  timeoutMs?: number
}

export function validateConfig(config: BrowserConfig = {}): Required<Omit<BrowserConfig, 'executablePath'>> & Pick<BrowserConfig, 'executablePath'> {
  if (config.executablePath !== undefined && !/\S/u.test(config.executablePath)) {
    throw new Error('browser-interno: executablePath vazio')
  }
  if (config.port !== undefined && (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535)) {
    throw new Error('browser-interno: port inválida')
  }
  return {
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
  private readonly listeners = new Map<string, Set<(params: unknown) => void>>()

  private readonly transport: CdpTransport
  private readonly timeoutMs: number

  constructor(transport: CdpTransport, timeoutMs = 30_000) {
    this.transport = transport
    this.timeoutMs = timeoutMs
    transport.onMessage((raw) => this.dispatch(raw))
  }

  private dispatch(raw: string): void {
    let msg: { id?: number; method?: string; params?: unknown; result?: unknown; error?: { message?: string } }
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
      for (const listener of this.listeners.get(msg.method) ?? []) listener(msg.params)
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

  on(method: string, listener: (params: unknown) => void): () => void {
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
  links: { text: string; href: string }[]
}

const SNAPSHOT_EXPRESSION = `(() => ({
  url: location.href,
  title: document.title,
  text: (document.body?.innerText ?? '').slice(0, 20000),
  links: [...document.querySelectorAll('a[href]')].slice(0, 200).map(a => ({ text: (a.textContent ?? '').trim().slice(0, 120), href: a.href })),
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
    await this.call('Page.navigate', { url })
  }

  async snapshot(): Promise<PageSnapshot> {
    const result = await this.call<{ result?: { value?: PageSnapshot } }>('Runtime.evaluate', {
      expression: SNAPSHOT_EXPRESSION, returnByValue: true,
    })
    const value = result.result?.value
    if (!value) throw new Error('browser-interno: página sem snapshot (ainda carregando?)')
    return value
  }

  /** Clica no primeiro elemento que casa com o seletor CSS ou texto visível. */
  async click(selectorOrText: string): Promise<boolean> {
    const expression = `(() => {
      const q = ${JSON.stringify(selectorOrText)};
      let el = null;
      try { el = document.querySelector(q); } catch {}
      if (!el) el = [...document.querySelectorAll('a,button,[role=button],input[type=submit]')]
        .find(e => (e.textContent ?? e.value ?? '').trim().toLowerCase().includes(q.toLowerCase()));
      if (!el) return false;
      el.scrollIntoView({ block: 'center' });
      el.click();
      return true;
    })()`
    const result = await this.call<{ result?: { value?: boolean } }>('Runtime.evaluate', {
      expression, returnByValue: true,
    })
    return result.result?.value === true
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

  /** Screenshot PNG em base64. */
  async screenshot(): Promise<string> {
    const result = await this.call<{ data?: string }>('Page.captureScreenshot', { format: 'png' })
    if (!result.data) throw new Error('browser-interno: screenshot vazio')
    return result.data
  }
}

/** Navegador interno: processo Chromium + perfil persistente + abas por chave. */
export class InternalBrowser {
  private process: ChildProcess | undefined
  private cdp: CdpClient | undefined
  private readonly pages = new Map<string, BrowserPage>()
  private readonly config: ReturnType<typeof validateConfig>

  constructor(config: BrowserConfig = {}) {
    this.config = validateConfig(config)
  }

  get running(): boolean { return this.cdp !== undefined }

  async start(): Promise<void> {
    if (this.cdp) return
    const executable = findExecutable(this.config)
    mkdirSync(this.config.userDataDir, { recursive: true })
    const args = [
      `--remote-debugging-port=${this.config.port}`,
      `--user-data-dir=${this.config.userDataDir}`,
      '--no-first-run', '--no-default-browser-check',
      ...(this.config.headless ? ['--headless=new'] : []),
      'about:blank',
    ]
    this.process = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    const wsUrl = await this.waitForDevToolsUrl()
    const socket = new WebSocket(wsUrl)
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true })
      socket.addEventListener('error', () => reject(new Error('browser-interno: falha ao conectar no CDP')), { once: true })
    })
    this.cdp = new CdpClient({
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
        if (match) { clearTimeout(timer); resolve(match[1]) }
      }
      proc.stderr?.on('data', onData)
      proc.stdout?.on('data', onData)
      proc.once('exit', (code) => { clearTimeout(timer); reject(new Error(`browser-interno: navegador saiu (código ${code})`)) })
    })
  }

  /** Aba da sessão (cria na primeira vez; cada conversa tem a sua, como no Studio). */
  async page(sessionKey = 'default'): Promise<BrowserPage> {
    await this.start()
    const existing = this.pages.get(sessionKey)
    if (existing) return existing
    const cdp = this.cdp as CdpClient
    const { targetId } = await cdp.call<{ targetId: string }>('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await cdp.call<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true })
    const page = new BrowserPage(cdp, targetId, sessionId)
    this.pages.set(sessionKey, page)
    return page
  }

  async closePage(sessionKey = 'default'): Promise<void> {
    const page = this.pages.get(sessionKey)
    if (!page || !this.cdp) return
    this.pages.delete(sessionKey)
    await this.cdp.call('Target.closeTarget', { targetId: page.targetId }).catch(() => undefined)
  }

  async close(): Promise<void> {
    this.pages.clear()
    this.cdp?.close()
    this.cdp = undefined
    this.process?.kill()
    this.process = undefined
  }
}
