# martelo-plugins

Plugins do Martelo para o [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
(`dsh`), trazendo recursos do **llama-studio** sem remendar o núcleo do fork
([martelo-harness](https://github.com/locdown2311/martelo-harness)) — assim o
fork continua sincronizável com o upstream, que está em developer preview.

| Plugin | O que faz | Encaixe no dsh |
|---|---|---|
| [`@martelo/dsh-llm-key-rotation`](packages/llm-key-rotation) | Rotação de chaves entre contas no caminho real: adaptador OpenAI-compatível próprio (NIM e derivados), rodízio por disparo, teto 40/min por chave, fila, troca em 429, medidor somando tudo | adaptador em `ctx.llm` + `agent/request-error` |
| [`@martelo/dsh-browser-interno`](packages/browser-interno) | Navegador interno com painel ao vivo: Chromium/Edge próprio, perfil persistente, aba por conversa, ferramentas `browser_*`, screencast + "assumir o mouse" | `ctx.browserUse` (costura vendorizada `@martelo/dsh-browser-use-seam`, incluída no bundle)  + `ctx.tools` + aba React no slot `conversation.view` |
| [`@martelo/dsh-web-search`](packages/web-search) | Pesquisa sem chave via Bing RSS, DuckDuckGo HTML e SearXNG opcional | Provedor **Martelo Web** do serviço `ctx.web` |

**[Novidades da versão 0.3.18 e orientações de atualização](CHANGELOG.md)**

## Instalar no dsh

No gerenciador de plugins do dsh, instale pela URL do repositório:

```
https://github.com/locdown2311/martelo-plugins
```

A raiz é um bundle (`dsh.bundle` no `package.json` + `cordis.patch.yml`)
que monta os três plugins de uma vez, já com configuração padrão. Cada
pacote em `packages/*` também é bundle próprio, instalável separado pelo
subdiretório (`.../martelo-plugins#path:packages/llm-key-rotation`).

Para pesquisar sem a API DeepSeek, abra **Plug-ins → Web search and fetch** e selecione **Martelo Web** na pesquisa e **HTTP** na leitura de URLs. Salve a seleção. O [guia de pesquisa](packages/web-search/README.md) explica os serviços públicos e a opção de instância própria.

Para usar a rotação NVIDIA, cadastre as chaves de cada conta no cofre ou ambiente
do Harness. O bundle usa as referências `NVIDIA_API_KEY_1`, `NVIDIA_API_KEY_2`
e `NVIDIA_API_KEY_3`. Ajuste a lista `keys` da rota `nim` às contas disponíveis.
Consulte o [guia de modelos](packages/llm-key-rotation/README.md) para configurar
visão, raciocínio e janela de contexto.

Abra a aba **Navegador** na conversa. O painel usa a rota autenticada
`/martelo-panel` do Harness. O perfil padrão dispensa porta e token adicionais.
O [guia do navegador](packages/browser-interno/README.md) explica como assumir
o controle, capturar imagens e gravar a aba.

## Desenvolvimento

```sh
npm test   # testes dos plugins + inspeção de bundle, sem rede
npm run build  # regenera lib/ a partir de src/ (lib/ vai commitado)
```

## Estado honesto

- v0.3.5 corrige o "canal do painel desconectado": a normalização de rota
  gerava `/panel/panel/state` (404 em tudo) e o registro da rota lia
  `ctx.get('webServer')` uma vez na montagem (corrida — agora
  `ctx.inject(['webServer'], ...)`, padrão oficial). A aba mostra a causa
  real (status/URL) e falha ao lançar o Chromium vira evento nomeado.
- v0.3.4 corrige o registro do client e a auditoria completa: componente como 2º argumento do slots.register, dsh.client.inject declarado, painel na rota /martelo-panel do webServer (sem porta/token fixos, sem CORS *), duplicados degradando com aviso. v0.3.4 também corrige o carregamento do client do navegador: o client-modules
  do dsh serve `lib/client.js` e exige registro via
  `window.__ModuleLoader__.load({ id, factory })`; o nosso era ESM solto e
  falhava com "loaded without registering". O build agora empacota painel +
  registro nesse formato (react via `require` da tabela de módulos), com
  teste que replica o carregamento num sandbox.

- v0.3.3 vendoriza a costura `ctx.browserUse`
  (`packages/browser-use-seam`, implementação própria do contrato lido no
  DeepSeek Harness, MIT): a versão publicada de
  `@deepseek-ai/dsh-browser-use` no registro é incompatível com o
  DSH 0.3.0-rc.3, então o bundle não depende de nenhum pacote
  `@deepseek-ai/*` do registro — instala só com o que está no Git +
  serviços do perfil padrão. Teste de dependências guarda isso.
- v0.3.2 corrige a ativação no Cordis (erros "without inject/provide" na
  instalação): sem `export default` (o Loader descartava o `inject`),
  serviços próprios via `ctx.provide` e `credentials` opcional via `ctx.get`.

- Rotação: pool consultado a cada disparo pelo adaptador próprio, testado
  contra mock OpenAI-compatível local (contas diferentes, teto, 429,
  streaming). Falta disparar dentro do dsh rodando.
- Navegador com aba por conversa, controle manual e histórico. O teste opcional
  MARTELO_CHROME=1 usa Chrome ou Edge real com perfil temporário. Veja o
  [guia do painel](packages/browser-interno/README.md). A interface do
  Harness Desktop ainda precisa de validação no aplicativo.

Licença MIT.
