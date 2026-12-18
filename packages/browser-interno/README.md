# @martelo/dsh-browser-interno

## Abas retráteis da conversa

Quando o painel do Martelo está habilitado, a faixa Chat, Trajetória e Navegador recolhe após três segundos fora de uso. Passe o mouse sobre a linha azul ou use Tab para revelar as abas. O alfinete à direita mantém a faixa aberta enquanto essa barra estiver montada. Clique de novo para liberar. O plugin mantém a faixa aberta durante a navegação por teclado ou quando o menu indica que está expandido.

A personalização existe apenas enquanto o plugin está carregado. Ela requer os marcadores de interface do DSH Desktop 0.3.0-rc.3. Se eles não estiverem presentes, a barra original permanece visível.

## Encerramento da aba

Cada conversa tem um prazo de inatividade independente. Em `config` do navegador, `idleTimeoutMs: 300000` equivale a cinco minutos. Use `0` para desativar a expiração. A contagem considera ações do painel e ferramentas do agente. Assistir à prévia ou interagir diretamente com uma janela externa não renova o prazo. Durante gravações, operações do agente e controle manual a aba fica protegida. Devolva o controle ao agente quando terminar.

Use **Encerrar aba** ou `browser_close` para fechar imediatamente. O plugin também escuta os eventos de exclusão `workspace/session-deleted` e `session-manager/session-deleted` em hosts que os emitem com `sessionId`. Ao fechar a última aba gerenciada, o processo próprio termina. O perfil e os arquivos salvos permanecem em disco. Salve formulários e progresso do jogo antes de sair. O painel ocioso só volta a mostrar a página após uma nova ação.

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

O Desktop pede o quadro mais recente do Chromium, com meta de 60 FPS.
O contador mostra os quadros carregados por segundo na prévia. Em páginas
estáticas, o valor pode cair a zero. A gravação mantém sua própria cadência.
Janelas da mesma aba compartilham a captura. Sem pedidos por 1,5 segundo,
a prévia do Desktop libera a transmissão. Se a transmissão não iniciar, o
painel usa capturas JPEG individuais. Na web, o painel prioriza eventos SSE.

O webServer do Harness
autentica as rotas em /martelo-panel. A configuração padrão dispensa porta e
token adicionais.

## Configuração

Os dois bundles ativam headless. Cada conversa tem uma janela invisível para
evitar timeouts de captura em abas de fundo. Defina headless como false para
ver a janela externa. O navegador inicia no primeiro uso e procura Edge, Chrome
ou Chromium. Use executablePath para indicar outro caminho e userDataDir para
escolher uma pasta de perfil exclusiva do plugin.

## Captura e gravação

O cursor verde acompanha os movimentos do agente no painel e destaca o clique.
Ao encontrar uma janela cobrindo o alvo, confira o texto fornecido por
browser_click e os controles de browser_snapshot antes de tentar novamente.

**Capturar PNG** salva a área visível. **Página inteira** salva o conteúdo
renderizado, até 50 megapixels e 32000 pixels por dimensão. Para páginas com
carregamento progressivo, role até as seções antes da captura.

**Gravar aba** inicia um vídeo WebM (VP8) sem áudio. **Parar** finaliza o arquivo.
A gravação inclui a área visível do site, sem o cursor sobreposto pelo painel,
outras janelas ou a interface do Harness. A taxa de quadros varia conforme a
carga do Chrome. O vídeo termina ao fechar a aba do Chrome, assumir o controle
manual ou chegar a dez minutos. Sair da vista Navegador pode manter a gravação
ativa. Pare antes de digitar dados privados.

Os arquivos ficam em `~/Martelo/Capturas` no computador que executa o host.
A opção `captureDir` do plugin permite configurar outro diretório absoluto.
O agente recebe o caminho do arquivo e pode mostrá-lo em uma resposta.

## Ferramentas


| Ferramenta | O que faz |
|---|---|
| `browser_navigate` | Abre URL http(s) na aba da sessão |
| `browser_snapshot` | URL, título, texto visível e links da página |
| `browser_click` | Clica por seletor CSS ou texto visível |
| `browser_hover` | Move o cursor sem clicar |
| `browser_scroll` | Rola por deltaY em pixels e informa posição e altura |
| `browser_record` | Inicia, consulta ou encerra vídeo da aba com action igual a start, status ou stop |
| `browser_type` | Digita num campo (seletor CSS), disparando input/change |
| `browser_screenshot` | Salva PNG da área visível ou da página inteira com fullPage e retorna o caminho |
| `browser_close` | Fecha a aba da sessão (o perfil continua) |

## Testes

Execute npm test na raiz. Para incluir o teste com Chrome ou Edge real no
PowerShell, defina $env:MARTELO_CHROME='1' antes de executar npm test. Esse
teste usa uma página local e um perfil temporário. A interface Electron do
Harness precisa de validação separada.
