// Gerado por scripts/build.mjs — não editar. Registro no formato do
// client-modules do dsh: __ModuleLoader__.load({ id, factory(require) }).
window.__ModuleLoader__.load({
  id: '@martelo/dsh-browser-interno',
  factory(require) {
/**
 * Painel ao vivo do navegador interno (React, padrão client-ui do dsh):
 * screencast da aba em tempo real, barra de endereço e "assumir o mouse" —
 * clique, roda e teclado do usuário são despachados ao Chromium via canal
 * local do plugin (src/panel.ts). Enquanto o agente opera pelas ferramentas
 * browser_*, o usuário vê cada passo aqui e pode intervir a qualquer hora.
 */
const { createElement: h, useEffect, useRef, useState } = require('react')
                                                                                 
// Sem importar ../core.ts: o client roda no navegador e o core é Node/CDP.
                                                                                                   
function panelPointToPage(point                                      , rendered                                   , device                                   )                           {
  const scale = Math.min(rendered.width / device.width, rendered.height / device.height)
  const padX = (rendered.width - device.width * scale) / 2
  const padY = (rendered.height - device.height * scale) / 2
  return {
    x: Math.round(Math.min(Math.max((point.offsetX - padX) / scale, 0), device.width)),
    y: Math.round(Math.min(Math.max((point.offsetY - padY) / scale, 0), device.height)),
  }
}

                                    
                                                                           
                   
                                                  
                    
                                               
                  
 

                      
                  
             
               
                                             
 

const styles                                = {
  root: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 320, background: '#111', color: '#eee' },
  bar: { display: 'flex', gap: 8, padding: 8, alignItems: 'center', background: '#1c1c1c' },
  address: { flex: 1, padding: '6px 10px', borderRadius: 6, border: '1px solid #444', background: '#222', color: '#eee' },
  button: { padding: '6px 12px', borderRadius: 6, border: '1px solid #444', background: '#2a2a2a', color: '#eee', cursor: 'pointer' },
  stage: { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', outline: 'none' },
  frame: { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', cursor: 'pointer', userSelect: 'none' },
  status: { padding: '4px 10px', fontSize: 12, opacity: 0.8, background: '#1c1c1c' },
}

function BrowserPanel({ panelBase, panelToken, session = 'default' }                   ) {
  const [frame, setFrame] = useState                             ()
  const [state, setState] = useState                        ()
  const [address, setAddress] = useState('')
  const [error, setError] = useState                    ()
  const [takeover, setTakeover] = useState(true)
  const imgRef = useRef                  (null)

  useEffect(() => {
    const base = panelBase || '/martelo-panel'
    const framesUrl = `${base}/panel/frames?session=${encodeURIComponent(session)}&token=${encodeURIComponent(panelToken)}`
    const source = new EventSource(framesUrl)
    source.addEventListener('frame', (event) => {
      setFrame(JSON.parse((event                ).data)                   )
      setError(undefined)
    })
    source.addEventListener('state', (event) => {
      const next = JSON.parse((event                ).data)              
      setState(next)
      setAddress(next.url)
      setError(undefined)
    })
    source.addEventListener('panel-error', (event) => {
      const data = JSON.parse((event                ).data)                      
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
      }).catch((e) => setError(`canal do painel: GET ${base}/panel/state falhou (${(e         ).message})`))
    }
    return () => source.close()
  }, [panelBase, panelToken, session])

  const post = async (path        , body                         ) => {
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
      const next = await post('/panel/navigate', { url })              
      setState({ running: true, ...next })
      setError(undefined)
    } catch (e) { setError((e         ).message) }
  }

  const pagePoint = (event                         ) => {
    const img = imgRef.current
    if (!img || !frame) return undefined
    const rect = img.getBoundingClientRect()
    return panelPointToPage(
      { offsetX: event.clientX - rect.left, offsetY: event.clientY - rect.top },
      { width: rect.width, height: rect.height },
      { width: frame.metadata.deviceWidth, height: frame.metadata.deviceHeight },
    )
  }

  const onClick = async (event            ) => {
    if (!takeover) return
    const point = pagePoint(event)
    if (!point) return
    await post('/panel/input', {
      kind: 'mouse', ...point,
      button: event.button === 2 ? 'right' : event.button === 1 ? 'middle' : 'left',
      clickCount: event.detail || 1,
      alt: event.altKey, ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey,
    }).catch((e) => setError((e         ).message))
  }

  const onWheel = async (event            ) => {
    if (!takeover) return
    const point = pagePoint(event)
    if (!point) return
    await post('/panel/input', { kind: 'wheel', ...point, deltaX: event.deltaX, deltaY: event.deltaY })
      .catch((e) => setError((e         ).message))
  }

  const onKeyDown = async (event               ) => {
    if (!takeover) return
    event.preventDefault()
    await post('/panel/input', {
      kind: 'key', key: event.key, code: event.code,
      ...(event.key.length === 1 && !event.ctrlKey && !event.metaKey ? { text: event.key } : {}),
      alt: event.altKey, ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey,
    }).catch((e) => setError((e         ).message))
  }

  return h('div', { style: styles.root },
    h('div', { style: styles.bar },
      h('input', {
        style: styles.address, value: address, placeholder: 'https://…',
        onChange: (e                               ) => setAddress(e.target.value),
        onKeyDown: (e                 ) => { if (e.key === 'Enter') void navigate() },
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
      onKeyDown: (e               ) => void onKeyDown(e), 'aria-label': 'Página ao vivo',
    }, frame
      ? h('img', {
          ref: imgRef, style: styles.frame,
          src: `data:image/jpeg;base64,${frame.data}`,
          alt: state?.title || 'Página do navegador interno', draggable: false,
          onClick: (e            ) => void onClick(e),
          onContextMenu: (e            ) => { e.preventDefault(); void onClick(e) },
          onWheel: (e            ) => void onWheel(e),
        })
      : h('p', null, error ?? 'Abrindo a aba…')),
    h('div', { style: styles.status },
      error ?? `${state?.title || 'Navegador interno'} — ${state?.url ?? ''} · sessão ${session}`,
      frame ? ` · frame ${frame.metadata.deviceWidth}×${frame.metadata.deviceHeight}` : ''),
  )
}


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

                               
                    
                     
                  
                
 

                         
          
                                                          
                                                                         
   
                                                                         
                        
 

/** Registra a aba no slot; `component` é o BrowserPanel (React) no client real. */
function registerBrowserView(
  ctx               ,
  config              ,
  component                                                                                ,
)       {
  // Componente é o 2º argumento do register (ui-renderer registry), não
  // dentro das options. panelBase vazio = mesma origem (rota do webServer).
  ctx.slots.inject('conversation.view', () => ctx.slots.register({
    name: 'conversation.view',
    id: 'martelo-browser',
    order: config.order ?? 45,
    label: () => 'Navegador',
  }, () => component({
    panelBase: config.panelBase ?? '',
    panelToken: config.panelToken ?? '',
    session: config.session ?? 'default',
  })))
}

    return {
      inject: ['slots'],
      BrowserPanel,
      apply(ctx, config = {}) {
        const read = (key) => {
          const value = config?.[key]
          const resolved = value && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
          return typeof resolved === 'string' && resolved ? resolved : undefined
        }
        registerBrowserView(ctx, { panelBase: read('panelBase') ?? '', panelToken: read('panelToken') ?? '' }, (props) => BrowserPanel(props))
      },
    }
  },
})
