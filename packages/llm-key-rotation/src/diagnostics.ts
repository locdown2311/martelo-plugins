import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface VisionEvent {
  id: string
  etapa: 'nativa' | 'auxiliar' | 'cache' | 'texto' | 'espera'
  modelo: string
  ms: number
  resultado: string
  http?: number
}

// Só metadados. Nunca incluir corpo HTTP, anexos, identificadores de sessão ou chaves.
export function writeVisionEvent(event: VisionEvent, directory = join(homedir(), 'Martelo', 'Diagnosticos')) {
  mkdirSync(directory, { recursive: true })
  const path = join(directory, 'visao.log')
  if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) >= 512 * 1024) {
    renameSync(path, path + '.1')
  }
  appendFileSync(path, JSON.stringify({ data: new Date().toISOString(), ...event }) + '\n', { mode: 0o600 })
}

export function visionFailure(error: unknown) {
  const { status, code, message } = (error ?? {}) as { status?: number; code?: string; message?: string }
  const screening = /content safety screening/i.test(message ?? '')
  const resultado = screening && status === 503 ? 'triagem indisponível'
    : screening && status === 422 ? 'entrada rejeitada pela triagem'
    : code === 'NETWORK' ? 'falha de rede'
    : code === 'ABORTED' ? 'cancelado'
    : message === 'Resposta visual vazia' ? 'resposta vazia'
    : status ? 'erro HTTP' : 'falha na leitura'
  return { resultado, ...(status ? { http: status } : {}) }
}
