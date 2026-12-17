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
  running: boolean
  url: string
  title: string
  viewport: { width: number; height: number }
}

const styles: Record<string, CSSProperties> = {
  root: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 320, background: '#111', color: '#eee' },
  bar: { display: 'flex', gap: 8, padding: 8, alignItems: 'center', background: '#1c1c1c' },
  address: { flex: 1, padding: '6px 10px', borderRadius: 6, border: '1px solid #444', background: '#222', color: '#eee' },
  button: { padding: '6px 12px', borderRadius: 6, border: '1px solid #444', background: '#2a2a2a', color: '#eee', cursor: 'pointer' },
  stage: { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', outline: 'none' },
  frame: { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', cursor: 'pointer', userSelect: 'none' },
  status: { padding: '4px 10px', fontSize: 12, opacity: 0.8, background: '#1c1c1c' },
}

export function BrowserPanel({ panelBase, panelToken, session = 'default' }: BrowserPanelProps) {
  const [frame, setFrame] = useState<ScreencastFrame | undefined>()
  const [state, setState] = useState<PanelState | undefined>()
  const [address, setAddress] = useState('')
  const [error, setError] = useState<string | undefined>()
  const [takeover, setTakeover] = useState(true)
  const imgRef = useRef<HTMLImageElement>(null)

  useEffect(() => {
    const base = panelBase || '/martelo-panel'
    const framesUrl = `${base}/panel/frames?session=${encodeURIComponent(session)}&token=${encodeURIComponent(panelToken)}`
    const source = new EventSource(framesUrl)
    source.addEventListener('frame', (event) => {
      setFrame(JSON.parse((event as MessageEvent).data) as ScreencastFrame)
      setError(undefined)
    })
    source.addEventListener('state', (event) => {
      const next = JSON.parse((event as MessageEvent).data) as PanelState
      setState(next)
      setAddress(next.url)
      setError(undefined)
    })
    source.addEventListener('panel-error', (event) => {
      const data = JSON.parse((event as MessageEvent).data) as { error?: string }
      setError(`painel: ${data.error ?? 'erro no host do plugin'}`)
    })
    // EventSource não expõe status/corpo: sonda /panel/state para mostrar a
    // causa real (404 rota ausente, 401/403 auth, 500 com mensagem) em vez
    // de genérico que exige print para diagnosticar.
    source.onerror = () => {
      void fetch(`${base}/panel/state?session=${encodeURIComponent(session)}`, {
        headers: { 'x-martelo-panel-token': panelToken },
      }).then(async (response) => {
        const body = await response.text().catch(() => '')
        setError(response.ok
          ? `canal SSE caiu mas ${base}/panel/state respondeu 200 — recarregue a aba`
          : `canal do painel: GET ${base}/panel/state → HTTP ${response.status}${body ? ` — ${body.slice(0, 200)}` : ''}`)
      }).catch((e) => setError(`canal do painel: GET ${base}/panel/state falhou (${(e as Error).message})`))
    }
    return () => source.close()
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

  const navigate = async () => {
    const url = /^https?:\/\//u.test(address) ? address : `https://${address}`
    try {
      const next = await post('/panel/navigate', { url }) as PanelState
      setState({ running: true, ...next })
      setError(undefined)
    } catch (e) { setError((e as Error).message) }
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
    await post('/panel/input', {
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
    await post('/panel/input', { kind: 'wheel', ...point, deltaX: event.deltaX, deltaY: event.deltaY })
      .catch((e) => setError((e as Error).message))
  }

  const onKeyDown = async (event: KeyboardEvent) => {
    if (!takeover) return
    event.preventDefault()
    await post('/panel/input', {
      kind: 'key', key: event.key, code: event.code,
      ...(event.key.length === 1 && !event.ctrlKey && !event.metaKey ? { text: event.key } : {}),
      alt: event.altKey, ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey,
    }).catch((e) => setError((e as Error).message))
  }

  return h('div', { style: styles.root },
    h('div', { style: styles.bar },
      h('input', {
        style: styles.address, value: address, placeholder: 'https://…',
        onChange: (e: { target: { value: string } }) => setAddress(e.target.value),
        onKeyDown: (e: { key: string }) => { if (e.key === 'Enter') void navigate() },
        'aria-label': 'Endereço',
      }),
      h('button', { style: styles.button, onClick: () => void navigate() }, 'Ir'),
      h('button', {
        style: { ...styles.button, ...(takeover ? { borderColor: '#51d6ac' } : {}) },
        onClick: () => setTakeover((v) => !v),
        title: 'Quando ligado, clique/teclado aqui pilotam a aba',
      }, takeover ? 'Você no controle' : 'Assumir o mouse'),
    ),
    h('div', {
      style: styles.stage, tabIndex: 0,
      onKeyDown: (e: KeyboardEvent) => void onKeyDown(e), 'aria-label': 'Página ao vivo',
    }, frame
      ? h('img', {
          ref: imgRef, style: styles.frame,
          src: `data:image/jpeg;base64,${frame.data}`,
          alt: state?.title || 'Página do navegador interno', draggable: false,
          onClick: (e: MouseEvent) => void onClick(e),
          onContextMenu: (e: MouseEvent) => { e.preventDefault(); void onClick(e) },
          onWheel: (e: WheelEvent) => void onWheel(e),
        })
      : h('p', null, error ?? 'Abrindo a aba…')),
    h('div', { style: styles.status },
      error ?? `${state?.title || 'Navegador interno'} — ${state?.url ?? ''} · sessão ${session}`,
      frame ? ` · frame ${frame.metadata.deviceWidth}×${frame.metadata.deviceHeight}` : ''),
  )
}

