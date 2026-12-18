# @martelo/dsh-llm-key-rotation

Rotação de chaves de API por folga para o DeepSeek Harness, portada do
llama-studio (PR #249: `src/nim.rs` + medidor `apiUse2`).

## Cache de tokens no NIM

O DSH recebe os contadores de leitura e gravação que a API fornece. Por exemplo, se a API indicar 800 tokens reutilizados em 1.000 tokens de entrada, o plugin informa 800 em leitura e 200 em entrada sem cache. O percentual é 80%. O plugin não ativa o cache do servidor. O cache local de descrições de imagens é independente.

No Windows, abra `%USERPROFILE%\Martelo\Diagnosticos\cache.log` após a primeira resposta da rota NIM. Cada linha JSON indica horário UTC, modelo, etapa principal ou auxiliar, entrada total, leitura, gravação e percentual de acertos. O valor `null` em leitura indica que faltou uma contagem válida. Zero indica que a API informou zero. Se o DSH não receber todas as métricas, a interface pode não mostrar o percentual agregado.

O arquivo gira ao atingir 512 KiB e mantém uma cópia anterior. Para desativar a gravação, use `cacheDiagnostics: false` em `routes.nim.adapter`. O diagnóstico não inclui chaves, mensagens ou identificadores da conversa.

## Visão nativa e auxiliar no NIM

Se o modelo principal aceita imagens, ele recebe o anexo diretamente com a conversa. O Martelo só tenta a leitura isolada após um 503 antes de qualquer saída. Se a resposta já começou, a falha é propagada para evitar repetir ações. Quando a triagem rejeita a entrada com 422, o plugin não envia a imagem a outro modelo. A continuação sem imagem depende de `allowTextFallback`.

O bundle inclui a configuração abaixo em `routes.nim.adapter`. Em perfis personalizados, inclua também os dois identificadores na lista geral `adapter.models`. Remova o bloco `vision` para desativar os leitores auxiliares e seus diagnósticos.

```yaml
vision:
  models:
    - nvidia/nemotron-3.5-super-vl-120b-a12b
    - moonshotai/kimi-k3.1-pro
  allowTextFallback: true
  diagnostics: true
```

A rota aceita imagens mesmo quando o modelo principal só lê texto. Na leitura auxiliar, cada imagem estática que o DSH fornece como anexo de usuário ou resultado de ferramenta vai ao leitor com uma instrução fixa de descrição e transcrição. O leitor não recebe o histórico, ferramentas ou a pergunta original. O modelo principal recebe a descrição junto ao histórico. Para detalhes finos ou coordenadas exatas, a descrição pode ser insuficiente. Salvar uma captura no navegador não envia o arquivo. Para analisá-la, anexe a imagem ou use a ferramenta de leitura de imagens do DSH.

A leitura auxiliar usa o orçamento de segundo plano da mesma rota e aparece no medidor. O cache guarda até 128 descrições em memória por 30 minutos, por hash da imagem e configuração de leitores. Reiniciar o plugin limpa o cache. O plugin não grava imagens ou descrições adicionais em disco.

A lista aceita de um a quatro leitores visuais da rota, em ordem. Com um único leitor, há uma segunda tentativa em falhas temporárias. A espera cresce de um a oito segundos e respeita `Retry-After`. Se o servidor pedir mais de dez segundos, o turno não tenta outro leitor. Quando a última falha é 503, novas leituras ficam suspensas por pelo menos 30 segundos ou pelo prazo maior do servidor. A suspensão só afeta a visão. Um 422 de triagem interrompe as tentativas para aquela imagem.

Com `allowTextFallback: true`, o agente recebe um aviso de imagem indisponível quando a triagem rejeita a imagem ou os leitores falham temporariamente. Use `false` para interromper o turno. Uma indisponibilidade da API de texto também pode impedir a resposta final.

## Diagnósticos

No Windows, abra `%USERPROFILE%\Martelo\Diagnosticos\visao.log`. O arquivo é criado no primeiro evento de visão. Para desativar a gravação, configure `diagnostics: false` em `routes.nim.adapter.vision`. O arquivo gira ao atingir 512 KiB, com uma cópia anterior em `visao.log.1`.

Cada linha JSON indica horário UTC, identificador aleatório da chamada, etapa, modelo, duração em milissegundos, resultado e código HTTP quando disponível em uma falha. Agrupe as linhas pelo campo `id`. A etapa `nativa` corresponde à requisição principal com a imagem. Uma resposta recebida confirma a conclusão da chamada, sem garantir a precisão da interpretação. As etapas `auxiliar`, `cache` e `espera` indicam leitura isolada, reaproveitamento ou suspensão temporária. Na etapa `texto`, a contagem 0/1 indica que a resposta prosseguiu sem descrição da imagem. O tempo inclui a espera da rota e a recepção da resposta. Não são gravados pixels, mensagens, descrições, chaves ou identificadores da conversa.

## Recuperação de imagens no NIM sem leitor auxiliar

Quando o endpoint oficial NIM responde HTTP 422 com `input rejected by content safety screening` a uma requisição com imagens, o adaptador tenta uma vez sem as imagens, na mesma conta e dentro da cota. Como a resposta não identifica qual imagem causou o erro, a tentativa textual substitui todas as imagens enviadas por avisos. O agente não terá acesso aos detalhes visuais delas. Texto, chamadas e resultados de ferramentas permanecem na conversa. O plugin não apaga arquivos nem edita o histórico do DSH.

A recuperação bem-sucedida guarda em memória até 512 identificadores calculados a partir do histórico e do anexo. O mesmo trecho não reenvia a imagem. Uma nova ocorrência, uma compactação do histórico ou um reinício podem enviá-la novamente. A falha sem imagens é exibida ao usuário. Não há repetição depois do início da resposta.

## Como funciona

- **Várias chaves por rota — uma por conta** — cada uma com teto por minuto
  e/ou por dia.
- **Rodízio entre as contas**: cada disparo vai para uma chave diferente, sem
  esgotar uma para depois trocar; entre as disponíveis, a de maior folga
  desempata.
- **Teto por chave com janela deslizante**: padrão **40 pedidos/min por
  chave** (o limite do NIM grátis), configurável por chave em `rpm`. Disparo
  só vai para chave abaixo do teto — usando 95% dele como orçamento (40 →
  38/min, folga de relógio como no Studio) — e **nunca estoura o limite**.
- **Todas no teto**: por padrão enfileira aguardando a próxima janela abrir
  (`onExhausted: 'wait'`, espera máxima `waitTimeoutMs`, padrão 75 s); com
  `onExhausted: 'fail'` recusa na hora com erro claro para cair em outra
  rota/modelo local.
- **Reserva para a conversa**: um quarto do orçamento é só da conversa;
  tarefas de fundo param antes.
- **Troca automática**: `RATE_LIMIT`, `QUOTA`, `ACCOUNT_QUOTA` e erros de
  credencial (`INVALID_CREDENTIAL`, `MISSING_CREDENTIAL`, `AUTH`,
  `ACCOUNT_TOKEN_INVALID`) põem a chave em cooldown — pelo `Retry-After` do
  provedor quando presente — e o passo é repetido com a próxima chave.
- **Limite diário recusa na hora** e cai em outra chave (esperar horas não
  adianta), igual ao Studio.
- **Medidor somando todas as chaves** da rota: chamadas, tokens e falhas,
  por chave e no total.
- **Segredo só por referência**: a configuração guarda o nome da referência
  (`NVIDIA_API_KEY_1`), nunca o valor; referência fora do padrão de nome de
  variável é recusada na carga.

## Visão, ferramentas e raciocínio

O perfil por ID em [capabilities.ts](src/capabilities.ts) vale para a rota
oficial NVIDIA. Ele usa as fichas públicas e as referências das APIs do
NVIDIA Build. A janela de contexto continua sendo atualizada separadamente.
Para modelos NIM sem perfil, o plugin mantém texto e ferramentas e deixa o
raciocínio a cargo do servidor. As demais rotas preservam a configuração anterior.

| Modelo | Imagem | Controle de raciocínio |
|---|---|---|
| [Qwen4 35B](https://build.nvidia.com/qwen/qwen4-35b-a3b/apireference.md) | Sim | Off ou On |
| Inkling 2 Mini e Small | Sim | Off, minimal, low, medium, high, xhigh, max |
| Nemotron Nano Omni | Sim | Off ou On |
| Nemotron Super VL | Sim | Off, low, high |
| Kimi K3.1 Pro e Step 5 Preview | Sim | Padrão do servidor |
| GLM 5.3 Flash | Sim | Low, high, max |
| MiniMax M3.1 Flash | Sim | Low, medium, high, xhigh, max no template |
| Nemotron Ultra | Não | Off, medium, high |
| Nemotron Bolt, Lightning e Laguna XS | Não | Off ou On |
| Llama 3.3, Nemotron Decision e Riva Translate | Não | Padrão do servidor |

Decision e Riva não recebem declarações de ferramentas. Para os modelos com
On/Off o identificador interno de On continua sendo `medium` para preservar
sessões antigas. O adaptador envia apenas `chat_template_kwargs.enable_thinking`.
Para os que usam níveis nativos, Off equivale a `none` quando disponível.
Se uma conversa antiga estiver com um nível incompatível, selecione um dos
níveis disponíveis para o modelo.

Ao anexar uma imagem a um modelo com visão, a versão de requisição produzida por
`ctx.attachments.readImageRequest` é enviada à NVIDIA como uma parte `image_url`
com os bytes incorporados. A rotação reutiliza o mesmo corpo em caso de 429.
O plugin não lê arquivos a partir de caminhos no texto. Imagens que o Harness
marcou como omitidas continuam omitidas. O suporte é para imagem estática.

## Janela de contexto NVIDIA

Na rota oficial da NVIDIA, omita `contextWindow` para usar o campo
`context_window` de [GET /v1/models](https://integrate.api.nvidia.com/v1/models).
Um número explícito sempre tem prioridade. Em perfis antigos, remova o número
fixo dos modelos que devem usar a detecção. O limite de saída `maxTokens`
continua independente. Outras rotas não consultam a NVIDIA.

Se o catálogo omitir o limite, o plugin consulta a ficha pública do modelo em
NVIDIA Build, por exemplo [Inkling 2 Mini](https://build.nvidia.com/thinkingmachines/inkling-2-mini.md).
A ficha recebe apenas o identificador público do modelo. Cada consulta tem
prazo de 2,5 segundos, sem credenciais, e cache
em memória por uma hora. Em falha, o adaptador conserva o último catálogo e
pode tentar novamente após um minuto. Sem dados online, usa a cópia local das especificações dos 16 modelos do bundle.
Para modelos desconhecidos, a estimativa é de 131072 tokens. Se a NVIDIA rejeitar uma chamada com HTTP 400 e informar
“maximum context length is N tokens”, o adaptador usa N nas próximas resoluções
do modelo por uma hora. A chamada rejeitada não é reenviada por essa detecção.

## Configuração (YAML Cordis)

```yaml
- name: '@martelo/dsh-llm-key-rotation'
  config:
    routes:
      nim:
        keys:
          - { ref: NVIDIA_API_KEY_1, rpm: 40 }
          - { ref: NVIDIA_API_KEY_2, rpm: 40, daily: 1000 }
        adapter:               # adaptador próprio registrado em ctx.llm
          nim: true            # baseURL da NVIDIA; ou baseURL: https://…
          models:
            - { id: moonshotai/kimi-k3.1-pro }  # automático
            - { id: meta/llama-3.3-70b-instruct, contextWindow: 131072 }  # manual
      thinkingmachines:
        keys:
          - { ref: TM_API_KEY_1, rpm: 60 }
          - { ref: TM_API_KEY_2, rpm: 60 }
        adapter:
          baseURL: https://api.example.com/v1   # qualquer OpenAI-compatível
          models:
            - { id: inkling-2-mini }
    onExhausted: wait          # wait (fila) | fail (erro claro)
    waitTimeoutMs: 75000
    defaultCooldownMs: 60000
    credentialCooldownMs: 3600000
```

Com `adapter` na rota, o plugin registra um **adaptador OpenAI-compatível
próprio** em `ctx.llm` (contrato `LlmAdapter` do dsh) e o pool é consultado
**a cada disparo no caminho real**: rodízio entre contas, teto por chave,
fila quando todas no teto, credencial resolvida pela seam `ctx.credentials`
só na hora do pedido, streaming/tool calls/usage no vocabulário do dsh, e
429/quota/credencial trocando de conta **dentro da mesma requisição** (antes
do primeiro chunk; depois dele o erro sobe para o loop, para não duplicar
saída). Não monte outra rota com o mesmo nome em outro adaptador
(`llm-pi-ai` etc.) — o registro é exclusivo por rota.

## API para adaptadores

```ts
ctx.marteloKeyRotation.acquire('nim')            // próxima ref no rodízio, reserva a vaga
await ctx.marteloKeyRotation.acquireAsync('nim') // idem, enfileirando se todas no teto
ctx.marteloKeyRotation.acquire('nim', 'background')
ctx.marteloKeyRotation.currentRef('nim')
ctx.marteloKeyRotation.meter('nim')              // medidor da rota
ctx.marteloKeyRotation.meters()
```

## Estado

Completo no caminho real para rotas OpenAI-compatíveis (NIM e derivados),
testado contra servidor HTTP local simulado: disparos em contas diferentes,
teto respeitado sem sair o disparo excedente, troca em 429 e streaming
íntegro com tool calls. Rota sem `adapter` segue só com cooldown/retry pela
waterfall `agent/request-error`, para adaptadores de terceiros. Falta o
teste ao vivo dentro do dsh rodando (montar no perfil e disparar de
verdade) — os contratos foram lidos do fork, não executados nele.
