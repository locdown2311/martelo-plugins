# @martelo/dsh-browser-interno

Navegador interno para o DeepSeek Harness, portado do painel Navegador do
llama-studio (`src/browser.rs` + `ui/js/19-navegador.js`): o agente pilota um
Chromium/Edge **próprio**, com **perfil separado e persistente** (login e
sessão sobrevivem entre conversas), controlado pelo protocolo de depuração
do Chromium (CDP) via WebSocket — sem dependência externa.

Registra-se na costura oficial `ctx.browserUse` do dsh (registro exclusivo de
provedor; não monte junto de outro provedor de navegador) e expõe
ferramentas `browser_*` ao modelo. A aba acompanha o identificador da conversa ativa.
O perfil é compartilhado, portanto cookies e logins podem valer em mais de uma conversa.

## Uso

Abra **Navegador** na conversa. Digite um endereço ou peça ao agente para abrir
uma página. Use **Assumir controle** para clicar, rolar e digitar. Isso bloqueia
novas chamadas das ferramentas browser_* desta conversa, inclusive capturas.
Ações já iniciadas podem terminar. O bloqueio continua se você fechar o painel.
Use **Devolver ao agente** para liberar a aba.

O Desktop solicita imagens JPEG em sequência. Na web, o painel recebe eventos
SSE e passa a solicitar imagens se a transmissão falhar. O webServer do Harness
autentica as rotas em /martelo-panel. A configuração padrão dispensa porta e
token adicionais.

## Configuração

Os dois bundles ativam headless. Cada conversa tem uma janela invisível para
evitar timeouts de captura em abas de fundo. Defina headless como false para
ver a janela externa. O navegador inicia no primeiro uso e procura Edge, Chrome
ou Chromium. Use executablePath para indicar outro caminho e userDataDir para
escolher uma pasta de perfil exclusiva do plugin.

## Ferramentas


| Ferramenta | O que faz |
|---|---|
| `browser_navigate` | Abre URL http(s) na aba da sessão |
| `browser_snapshot` | URL, título, texto visível e links da página |
| `browser_click` | Clica por seletor CSS ou texto visível |
| `browser_type` | Digita num campo (seletor CSS), disparando input/change |
| `browser_screenshot` | PNG da página em base64 |
| `browser_close` | Fecha a aba da sessão (o perfil continua) |

## Testes

Execute npm test na raiz. Para incluir o teste com Chrome ou Edge real no
PowerShell, defina $env:MARTELO_CHROME='1' antes de executar npm test. Esse
teste usa uma página local e um perfil temporário. A interface Electron do
Harness precisa de validação separada.
