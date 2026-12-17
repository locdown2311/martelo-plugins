# martelo-plugins

Plugins do Martelo para o [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
(`dsh`), trazendo recursos do **llama-studio** sem remendar o núcleo do fork
([martelo-harness](https://github.com/locdown2311/martelo-harness)) — assim o
fork continua sincronizável com o upstream, que está em developer preview.

| Plugin | O que faz | Encaixe no dsh |
|---|---|---|
| [`@martelo/dsh-llm-key-rotation`](packages/llm-key-rotation) | Rotação de chaves entre contas no caminho real: adaptador OpenAI-compatível próprio (NIM e derivados), rodízio por disparo, teto 40/min por chave, fila, troca em 429, medidor somando tudo | adaptador em `ctx.llm` + `agent/request-error` |
| [`@martelo/dsh-browser-interno`](packages/browser-interno) | Navegador interno com painel ao vivo: Chromium/Edge próprio, perfil persistente, aba por conversa, ferramentas `browser_*`, screencast + "assumir o mouse" | `ctx.browserUse` + `ctx.tools` + aba React no slot `conversation.view` |

## Instalar no dsh

Cada plugin é um pacote independente (monorepo npm workspaces, TypeScript sem
dependência de runtime; Node >= 22). Na composição Cordis do seu perfil,
monte o plugin pelo nome do pacote:

```yaml
- name: '@martelo/dsh-llm-key-rotation'
  config:
    routes:
      nim:
        keys:
          - { ref: NVIDIA_API_KEY_1, rpm: 40 }
          - { ref: NVIDIA_API_KEY_2, rpm: 40 }
        adapter:
          nim: true
          models:
            - { id: meta/llama-3.3-70b-instruct, contextWindow: 131072 }

- name: '@martelo/dsh-browser-interno'
  config:
    headless: false
    panelPort: 4317
```

Segredo nunca vai em arquivo: a rotação só conhece **referências** de
credencial (`apiKeyEnv`/seam de credenciais do dsh), nunca o valor da chave.

## Desenvolvimento

```sh
npm test   # testes unitários dos dois plugins, sem rede
```

## Estado honesto

- Rotação: pool consultado a cada disparo pelo adaptador próprio, testado
  contra mock OpenAI-compatível local (contas diferentes, teto, 429,
  streaming). Falta disparar dentro do dsh rodando.
- Navegador: painel ao vivo (screencast + assumir o mouse) implementado no
  padrão client-ui do dsh e testado sem rede. Falta abrir a aba no perfil
  web do dsh contra Chromium real.

Licença MIT.
