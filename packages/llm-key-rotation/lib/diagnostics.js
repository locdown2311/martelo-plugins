import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'

import { homedir } from 'node:os'
import { join } from 'node:path'










// Só metadados. Nunca incluir corpo HTTP, anexos, identificadores de sessão ou chaves.
export function writeVisionEvent(event             , directory = join(homedir(), 'Martelo', 'Diagnosticos')) {
  writeEvent('visao.log', event, directory)
}

export function writeCacheEvent(event            , directory = join(homedir(), 'Martelo', 'Diagnosticos')) {
  writeEvent('cache.log', event, directory)
}

function writeEvent(file        , event                          , directory        ) {
  mkdirSync(directory, { recursive: true })
  const path = join(directory, file)
  if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) >= 512 * 1024) {
    renameSync(path, path + '.1')
  }
  appendFileSync(path, JSON.stringify({ data: new Date().toISOString(), ...event }) + '\n', { mode: 0o600 })
}

export function visionFailure(error         ) {
  const { status, code, message } = (error ?? {})
  const screening = /content safety screening/i.test(message ?? '')
  const resultado = screening && status === 503 ? 'triagem indisponível'
    : screening && status === 422 ? 'entrada rejeitada pela triagem'
    : code === 'NETWORK' ? 'falha de rede'
    : code === 'ABORTED' ? 'cancelado'
    : message === 'Resposta visual vazia' ? 'resposta vazia'
    : status ? 'erro HTTP' : 'falha na leitura'
  return { resultado, ...(status ? { http: status } : {}) }
}
