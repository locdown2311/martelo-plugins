/**
 * Painel ao vivo do navegador interno (React, padrão client-ui do dsh):
 * screencast da aba em tempo real, barra de endereço e "assumir o mouse" —
 * clique, roda e teclado do usuário são despachados ao Chromium via canal
 * local do plugin (src/panel.ts). Enquanto o agente opera pelas ferramentas
 * browser_*, o usuário vê cada passo aqui e pode intervir a qualquer hora.
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, MouseEvent, WheelEvent } from 'react'
// Sem importar ../core.ts: o client roda no navegador e o core é Node/CDP.
interface ScreencastFrame { data: string; metadata: { deviceWidth: number; deviceHeight: number } }
function panelPointToPage(point: { offsetX: number; offsetY: number }, rendered: { width: number; height: number }, device: { width: number; height: number }): { x: number; y: number } {
  const scale = Math.min(rendered.width / device.width, rendered.height / device.height)
  const padX = (rendered.width - device.width * scale) / 2
  const padY = (rendered.height - device.height * scale) / 2
  return {
    x: Math.round(Math.min(Math.max((point.offsetX - padX) / scale, 0), device.width)),
    y: Math.round(Math.min(Math.max((point.offsetY - padY) / scale, 0), device.height)),
  }
}

export interface BrowserPanelProps {
  /** Base do canal; vazio = rota /martelo-panel na mesma origem do dsh. */
  panelBase: string
  /** Token do canal (config do plugin client). */
  panelToken: string
  /** Aba/sessão exibida (uma por conversa). */
  session?: string
}

interface PanelState {
  cursor?: { x: number; y: number; pulse: boolean; action: string } | null
  media?: { path: string; recording: boolean; durationMs: number; error?: string }
  manual: boolean
  running: boolean
  url: string
  title: string
  viewport: { width: number; height: number }
}

const styles: Record<string, CSSProperties> = {
  root: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 320, background: '#111', color: '#eee' },
  bar: { flexWrap: 'wrap', display: 'flex', gap: 8, padding: 8, alignItems: 'center', background: '#1c1c1c' },
  address: { minWidth: 60, flex: 1, padding: '6px 10px', borderRadius: 6, border: '1px solid #444', background: '#222', color: '#eee' },
  button: { padding: '6px 12px', borderRadius: 6, border: '1px solid #444', background: '#2a2a2a', color: '#eee', cursor: 'pointer' },
  stage: { position: 'relative', flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', outline: 'none' },
  frame: { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', cursor: 'pointer', userSelect: 'none' },
  status: { padding: '4px 10px', fontSize: 12, opacity: 0.8, background: '#1c1c1c' },
}

export function BrowserPanel({ panelBase, panelToken, session = 'default' }: BrowserPanelProps) {
  const [frame, setFrame] = useState<ScreencastFrame | undefined>()
  const [state, setState] = useState<PanelState | undefined>()
  const [address, setAddress] = useState('')
  const [commandError, setCommandError] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [takeover, setTakeover] = useState(false)
  const [fps, setFps] = useState(0)
  const decoded = useRef(0)
  const [saved, setSaved] = useState('')
  const editing = useRef(false)
  const revision = useRef(0)
  const queue = useRef(Promise.resolve())
  const imgRef = useRef<HTMLImageElement>(null)

  useEffect(() => {
    const base = panelBase || '/martelo-panel'
    const query = '?session=' + encodeURIComponent(session)
    let closed = false
    let after = 0
    let previous = performance.now()
    const meter = setInterval(() => {
      const now = performance.now()
      setFps(Math.round(decoded.current * 1000 / Math.max(1, now - previous)))
      decoded.current = 0
      previous = now
    }, 1000)
    let timer: ReturnType<typeof setTimeout>
    let source: EventSource | undefined
    const controller = new AbortController()
    const update = (next: PanelState) => {
      setState(next)
      if (!next.running) setFrame(undefined)
      if (!editing.current) setAddress(next.url === 'about:blank' ? '' : next.url)
      setTakeover(next.manual)
    }
    const preview = async () => {
      if (closed) return
      if (document.hidden) {
        timer = setTimeout(preview, 500)
        return
      }
      const started = performance.now()
      let delay = 0
      const current = revision.current
      try {
        const response = await fetch(base + '/panel/preview' + query + '&after=' + after, {
          signal: controller.signal, headers: { 'x-martelo-panel-token': panelToken },
        })
        if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? 'HTTP ' + response.status)
        const next = await response.json()
        if (!closed && current === revision.current) {
          after = next.serial ?? 0
          delay = !next.running ? 750 : next.fallback || !next.serial ? 50 : Math.max(0, 1000 / 60 - (performance.now() - started))
          update(next)
          if (next.frame) setFrame(next.frame)
          setError(undefined)
        }
      } catch (e) {
        if (!closed) setError('Falha ao abrir a aba. ' + (e as Error).message)
        delay = 2500
      }
      if (!closed) timer = setTimeout(preview, delay)
    }
    const fallback = () => {
      if (closed) return
      clearTimeout(timer)
      source?.close()
      void preview()
    }
    if (location.protocol === 'dsh-app:' || typeof EventSource === 'undefined') fallback()
    else {
      source = new EventSource(base + '/panel/frames' + query + '&token=' + encodeURIComponent(panelToken))
      timer = setTimeout(fallback, 6000)
      source.addEventListener('frame', event => {
        clearTimeout(timer)
        setFrame(JSON.parse((event as MessageEvent).data))
        setError(undefined)
      })
      source.addEventListener('cursor', event => {
        const cursor = JSON.parse((event as MessageEvent).data)
        setState(previous => previous && { ...previous, cursor })
      })
      source.addEventListener('state', event => update(JSON.parse((event as MessageEvent).data)))
      source.addEventListener('panel-error', event => setError(JSON.parse((event as MessageEvent).data).error))
      source.onerror = fallback
    }
    return () => {
      closed = true
      clearInterval(meter)
      controller.abort()
      clearTimeout(timer)
      source?.close()
    }
  }, [panelBase, panelToken, session])

  const post = async (path: string, body: Record<string, unknown>) => {
    const response = await fetch(`${panelBase || '/martelo-panel'}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-martelo-panel-token': panelToken },
      body: JSON.stringify({ session, ...body }),
    })
    if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? `HTTP ${response.status}`)
    return response.json()
  }

  const command = (path: string, body: Record<string, unknown>) => {
    queue.current = queue.current.then(async () => {
      setCommandError(undefined)
      const result = await post(path, body)
      if (path === '/panel/close') {
        setFrame(undefined)
        setState(undefined)
        setAddress('')
      }
      if (path === '/panel/record') setSaved('')
      else if (result.path) setSaved(result.path)
      if (result.error) setCommandError(result.error)
      if (typeof result.manual === 'boolean') {
        if (result.manual && state?.media?.recording) setSaved('')
        revision.current++
        setTakeover(result.manual)
      }
    }).catch((e) => setCommandError(e.message))
    return queue.current
  }

  const navigate = async () => {
    if (!address.trim()) return
    editing.current = false
    const value = address.trim()
    const url = /^https?:\/\//iu.test(value) ? value : 'https://' + value
    await command('/panel/navigate', { url })
  }

  const pagePoint = (event: MouseEvent | WheelEvent) => {
    const img = imgRef.current
    if (!img || !frame) return undefined
    const rect = img.getBoundingClientRect()
    return panelPointToPage(
      { offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top },
      { width: rect.width, height: rect.height },
      { width: frame.metadata.deviceWidth, height: frame.metadata.deviceHeight },
    )
  }

  const onClick = async (event: MouseEvent) => {
    if (!takeover) return
    const point = pagePoint(event)
    if (!point) return
    await command('/panel/input', {
      kind: 'mouse', ...point,
      button: event.button === 2 ? 'right' : event.button === 1 ? 'middle' : 'left',
      clickCount: event.detail || 1,
      alt: event.altKey, ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey,
    }).catch((e) => setError((e as Error).message))
  }

  const onWheel = async (event: WheelEvent) => {
    if (!takeover) return
    const point = pagePoint(event)
    if (!point) return
    await command('/panel/input', { kind: 'wheel', ...point, deltaX: event.deltaX, deltaY: event.deltaY })
      .catch((e) => setError((e as Error).message))
  }

  const onKeyDown = async (event: KeyboardEvent) => {
    if (!takeover) return
    event.preventDefault()
    event.stopPropagation()
    await command('/panel/input', {
      kind: 'key', key: event.key, code: event.code,
      ...(event.key.length === 1 && !event.ctrlKey && !event.metaKey ? { text: event.key } : {}),
      alt: event.altKey, ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey,
    }).catch((e) => setError((e as Error).message))
  }

  const cursor = !takeover && state?.cursor
  const media = state?.media
  const recording = media?.recording
  return h('div', { style: styles.root },
    h('div', { style: styles.bar },
      ...[['back', '←', 'Voltar'], ['forward', '→', 'Avançar'], ['reload', '↻', 'Recarregar']].map(([action, icon, title]) =>
        h('button', { key: action, style: styles.button, title, 'aria-label': title,
          onClick: () => void command('/panel/history', { action }) }, icon)),
      h('input', {
        onFocus: () => { editing.current = true },
        onBlur: () => { editing.current = false },
        style: styles.address, value: address, placeholder: 'https://…',
        onChange: (e: { target: { value: string } }) => { editing.current = true; setAddress(e.target.value) },
        onKeyDown: (e: { key: string }) => { if (e.key === 'Enter') void navigate() },
        'aria-label': 'Endereço',
      }),
      h('button', { style: styles.button, onClick: () => void navigate() }, 'Ir'),
      h('button', {
        style: { ...styles.button, ...(takeover ? { borderColor: '#51d6ac' } : {}) },
        onClick: () => void command('/panel/control', { manual: !takeover }),
        title: 'O controle manual pausa as ferramentas do agente nesta aba',
      }, takeover ? 'Devolver ao agente' : 'Assumir controle'),
    ),
    h('div', { style: { ...styles.bar, paddingTop: 0 } },
      h('button', {
        style: styles.button, disabled: !state?.running || recording,
        title: recording ? 'Pare a gravação antes de encerrar' : 'Fecha somente a aba desta conversa',
        onClick: () => void command('/panel/close', {}),
      }, 'Encerrar aba'),
      h('button', { style: styles.button, onClick: () => void command('/panel/capture', {}) }, 'Capturar PNG'),
      h('button', { style: styles.button, onClick: () => void command('/panel/capture', { fullPage: true }) }, 'Página inteira'),
      h('button', {
        style: { ...styles.button, ...(recording ? { background: '#89283b' } : {}) },
        onClick: () => void command('/panel/record', { action: recording ? 'stop' : 'start' }),
      }, recording ? '■ Parar · ' + Math.floor(media.durationMs / 1000) + ' s' : '● Gravar aba'),
    ),
    h('div', {
      style: styles.stage, tabIndex: 0,
      onKeyDown: (e: KeyboardEvent) => void onKeyDown(e), 'aria-label': 'Página ao vivo',
    }, (!state?.running || state.url === 'about:blank') && !error
      ? h('p', null, 'Digite um endereço ou peça ao agente para abrir uma página.')
      : frame
      ? h('img', {
          ref: imgRef, style: styles.frame, onLoad: () => { decoded.current++ },
          src: `data:image/jpeg;base64,${frame.data}`,
          alt: state?.title || 'Página do navegador interno', draggable: false,
          onClick: (e: MouseEvent) => void onClick(e),
          onContextMenu: (e: MouseEvent) => { e.preventDefault(); void onClick(e) },
          onWheel: (e: WheelEvent) => void onWheel(e),
        })
      : h('p', null, error ?? 'Abrindo a aba…'),
      cursor && frame && h('svg', {
        style: { position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' },
        viewBox: '0 0 ' + frame.metadata.deviceWidth + ' ' + frame.metadata.deviceHeight,
        'aria-label': 'Cursor do agente',
      }, h('g', { style: { transform: 'translate(' + cursor.x + 'px,' + cursor.y + 'px)', transition: 'transform 120ms linear' } },
        h('circle', { r: cursor.pulse ? 31 : 17, fill: '#20dfbc44', stroke: '#16b997', strokeWidth: 2, style: { transition: 'r 140ms' } }),
        h('path', { d: 'M0 0 L9 36 L16 24 L29 23 Z', fill: '#0e6659', stroke: 'white', strokeWidth: 3, strokeLinejoin: 'round' }),
      ))),
    (saved || media?.path) && h('div', { style: { ...styles.status, overflowWrap: 'anywhere', userSelect: 'text' } },
      media?.error || (recording ? 'Gravando · ' + media.path : 'Arquivo · ' + (saved || media?.path))),
    h('div', { style: styles.status },
      takeover ? 'Controle manual · ' : 'Agente · ', commandError ?? error ?? `${state?.title || 'Navegador interno'} — ${state?.url ?? ''} · sessão ${session}`,
      frame ? ` · ${fps} FPS · ${frame.metadata.deviceWidth}×${frame.metadata.deviceHeight}` : ''),
  )
}

