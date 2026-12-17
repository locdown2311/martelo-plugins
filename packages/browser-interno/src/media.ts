import { randomUUID } from 'node:crypto'
import { mkdirSync, openSync, closeSync, writeSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

function destination(dir: string, extension: string): string {
  mkdirSync(dir, { recursive: true })
  return join(dir, new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8) + extension)
}

export function savePng(dir: string, data: string): string {
  const path = destination(dir, '.png')
  writeFileSync(path, Buffer.from(data, 'base64'), { flag: 'wx', mode: 0o600 })
  return path
}

// WebP com perda já contém um quadro-chave VP8. Empacotá-lo em WebM evita
// um segundo encoder, processos externos e armazenamento de frames em memória.
function uint(n: number, bytes = 4) {
  const b = Buffer.alloc(bytes)
  b.writeUIntBE(n, 0, bytes)
  return b
}
function element(id: string, ...parts: Buffer[]): Buffer {
  const size = parts.reduce((total, p) => total + p.length, 0)
  if (size >= 0xfffffff) throw new Error('Bloco WebM excessivo')
  return Buffer.concat([Buffer.from(id, 'hex'), uint(0x10000000 + size), ...parts])
}
function vp8(data: string) {
  const b = Buffer.from(data, 'base64')
  for (let offset = 12; offset + 8 <= b.length;) {
    const size = b.readUInt32LE(offset + 4)
    const start = offset + 8
    if (b.toString('ascii', offset, offset + 4) === 'VP8 ' && start + size <= b.length && size >= 10) {
      return { frame: b.subarray(start, start + size), width: b.readUInt16LE(start + 6) & 16383, height: b.readUInt16LE(start + 8) & 16383 }
    }
    offset = start + size + (size % 2)
  }
  throw new Error('Este Chromium não forneceu um quadro VP8 para gravação.')
}

export class TabRecording {
  readonly path: string
  private fd: number
  private started = performance.now()
  private durationOffset = 0
  private frames = 0
  private timer?: ReturnType<typeof setTimeout>
  private pending?: Promise<void>
  private stopped = false
  private failure?: string
  private dimensions = ''
  private endMs = 0
  private capture: () => Promise<string>

  constructor(dir: string, first: string, capture: () => Promise<string>) {
    const { width, height, frame } = vp8(first)
    this.capture = capture
    this.dimensions = width + 'x' + height
    this.path = destination(dir, '.webm')
    this.fd = openSync(this.path, 'wx', 0o600)
    try {
      const app = Buffer.from('Martelo')
      const header = element('1a45dfa3', element('4282', Buffer.from('webm')), element('4287', uint(2, 1)), element('4285', uint(2, 1)))
      const info = element('1549a966', element('2ad7b1', uint(1000000)), element('4d80', app), element('5741', app), element('4489', Buffer.alloc(8)))
      const tracks = element('1654ae6b', element('ae', element('d7', uint(1, 1)), element('73c5', uint(1, 1)),
        element('83', uint(1, 1)), element('86', Buffer.from('V_VP8')),
        element('e0', element('b0', uint(width)), element('ba', uint(height)))))
      const prefix = Buffer.concat([header, Buffer.from('1853806701ffffffffffffff', 'hex'), info])
      this.durationOffset = prefix.length - 8
      this.write(prefix)
      this.write(tracks)
      this.add(frame, 0)
      this.schedule()
    } catch (e) { closeSync(this.fd); throw e }
  }

  private write(data: Buffer) {
    if (writeSync(this.fd, data) !== data.length) throw new Error('Gravação incompleta no disco')
  }

  private add(frame: Buffer, ms: number) {
    this.write(element('1f43b675', element('e7', uint(ms)), element('a3', Buffer.from([0x81, 0, 0, 0x80]), frame)))
    this.frames++
    this.endMs = ms
  }

  private schedule(delay = 0) {
    this.timer = setTimeout(() => {
      const before = performance.now()
      this.pending = this.capture().then(data => {
        const { frame, width, height } = vp8(data)
        if (this.dimensions !== width + 'x' + height) throw new Error('A resolução da aba mudou')
        this.add(frame, Math.round(performance.now() - this.started))
      }).catch(e => { this.failure = String(e.message) }).finally(() => {
        if (this.failure || performance.now() - this.started >= 600000) this.finish()
        else if (!this.stopped) this.schedule(Math.max(0, 100 - (performance.now() - before)))
      })
    }, delay)
  }

  private finish() {
    if (this.fd < 0) return
    this.stopped = true
    this.endMs = Math.max(1, Math.round(performance.now() - this.started))
    const duration = Buffer.alloc(8)
    duration.writeDoubleBE(this.endMs)
    try { writeSync(this.fd, duration, 0, 8, this.durationOffset) }
    catch (e) { this.failure = String((e as Error).message) }
    finally { closeSync(this.fd); this.fd = -1 }
  }

  get status() {
    return { recording: !this.stopped, path: this.path, frames: this.frames, durationMs: this.endMs,
      ...(this.failure ? { error: this.failure } : {}) }
  }

  async stop() {
    this.stopped = true
    clearTimeout(this.timer)
    await this.pending
    this.finish()
    return this.status
  }
}
