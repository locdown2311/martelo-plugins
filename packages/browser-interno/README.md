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
- name: '@martelo/dsh-browser-interno'
  config:
    headless: false            # janela visível (padrão) ou true p/ fundo
    # executablePath: 'C:\Program Files\Microsoft\Edge\Application\msedge.exe'
    # userDataDir: '~/.martelo/browser-interno'   # perfil persistente
    # port: 0                  # porta de depuração (0 = efêmera)
    # timeoutMs: 30000
```

Sem `executablePath`, procura Edge/Chrome/Chromium nos lugares padrão do
Windows, macOS e Linux. O navegador só sobe no primeiro uso.

## Horizonte (ainda não implementado)

- **Painel visual ao vivo** na interface (screencast da aba + "assumir o
  mouse", como no llama-studio) — a parte de tela entra depois, em
  Vue + Tailwind.
- Anexar a um navegador já aberto (modo attach dos experimentais do dsh).
- Snapshot por árvore de acessibilidade (hoje: texto + links do DOM).
