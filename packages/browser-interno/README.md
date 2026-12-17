# @martelo/dsh-browser-interno

Navegador interno para o DeepSeek Harness, portado do painel Navegador do
llama-studio (`src/browser.rs` + `ui/js/19-navegador.js`): o agente pilota um
Chromium/Edge **próprio**, com **perfil separado e persistente** (login e
sessão sobrevivem entre conversas), controlado pelo protocolo de depuração
do Chromium (CDP) via WebSocket — sem dependência externa.

Registra-se na costura oficial `ctx.browserUse` do dsh (registro exclusivo de
provedor; não monte junto de outro provedor de navegador) e expõe
ferramentas `browser_*` ao modelo. Cada conversa usa sua aba pela chave
`session`.

## Ferramentas

| Ferramenta | O que faz |
|---|---|
| `browser_navigate` | Abre URL http(s) na aba da sessão |
| `browser_snapshot` | URL, título, texto visível e links da página |
| `browser_click` | Clica por seletor CSS ou texto visível |
| `browser_type` | Digita num campo (seletor CSS), disparando input/change |
| `browser_screenshot` | PNG da página em base64 |
| `browser_close` | Fecha a aba da sessão (o perfil continua) |

## Configuração (YAML Cordis)

```yaml
# host
- name: '@martelo/dsh-browser-interno'
  config:
    headless: false            # janela visível (padrão) ou true p/ fundo
    # executablePath: 'C:\Program Files\Microsoft\Edge\Application\msedge.exe'
    # userDataDir: '~/.martelo/browser-interno'   # perfil persistente
    # port: 0                  # porta de depuração (0 = efêmera)
    # timeoutMs: 30000
    panelPort: 4317            # canal local do painel (127.0.0.1)
    # panelToken: '…'          # ausente = gerado e exposto em ctx.marteloBrowserPanel

# client (padrão client-ui do dsh, React + slot conversation.view)
- name: '@martelo/dsh-browser-interno/client'
  config:
    panelBase: http://127.0.0.1:4317
    panelToken: '…'            # o mesmo do host
```

## Painel ao vivo

Aba **Navegador** ao lado de Chat: screencast da aba em tempo real
(CDP `Page.startScreencast`, frames JPEG via SSE do canal local), barra de
endereço, estado da sessão (título/URL) e **"assumir o mouse"** — clique,
roda e teclado no painel são despachados ao Chromium via CDP `Input`,
com conversão de coordenadas (escala/letterbox) para a página. Enquanto o
agente opera pelas ferramentas `browser_*`, você vê cada passo e pode
intervir. O canal escuta só em 127.0.0.1 e exige token.

Sem `executablePath`, procura Edge/Chrome/Chromium nos lugares padrão do
Windows, macOS e Linux. O navegador só sobe no primeiro uso.

## Estado

Provedor CDP, ferramentas, canal do painel e componente React prontos e
testados sem rede (framing do screencast, ack, mapeamento clique/tecla →
CDP Input, token/estado/frames/input do canal, registro da aba no slot).
Falta o teste ao vivo: montar host+client no perfil web do dsh, abrir a aba
Navegador e conferir screencast/clique contra um Chromium real — o slot
`conversation.view` e o formato de registro foram lidos do
`client-ui-stats` do fork, não executados nele. Fora do escopo: attach a
navegador já aberto e snapshot por árvore de acessibilidade.
