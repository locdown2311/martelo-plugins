# martelo-plugins

Plugins do Martelo para o [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
(`dsh`), trazendo recursos do **llama-studio** sem remendar o núcleo do fork
([martelo-harness](https://github.com/locdown2311/martelo-harness)) — assim o
fork continua sincronizável com o upstream, que está em developer preview.

| Plugin | O que faz | Encaixe no dsh |
|---|---|---|
| [`@martelo/dsh-llm-key-rotation`](packages/llm-key-rotation) | Rotação de chaves de API por folga: várias chaves por rota, janela móvel, reserva para a conversa, cooldown por Retry-After, medidor somando tudo | waterfall `agent/request-error` + `ctx.marteloKeyRotation` |
| [`@martelo/dsh-browser-interno`](packages/browser-interno) | Navegador interno: Chromium/Edge próprio com perfil persistente, aba por conversa, ferramentas `browser_*` para o agente | costura `ctx.browserUse` + `ctx.tools` |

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

- name: '@martelo/dsh-browser-interno'
  config:
    headless: false
```

Segredo nunca vai em arquivo: a rotação só conhece **referências** de
credencial (`apiKeyEnv`/seam de credenciais do dsh), nunca o valor da chave.

## Desenvolvimento

```sh
npm test   # testes unitários dos dois plugins, sem rede
```

## Estado honesto

- Rotação: núcleo, cooldown/retry e medidor prontos e testados. Os
  adaptadores atuais do dsh resolvem uma `apiKeyEnv` por rota e ainda não
  consultam o pool — ver limitação no README do plugin.
- Navegador: provedor CDP real (navegar, snapshot, clicar, digitar,
  screenshot). O painel visual ao vivo do llama-studio (screencast +
  "assumir o mouse") é o próximo passo, ainda não implementado.

Licença MIT.
