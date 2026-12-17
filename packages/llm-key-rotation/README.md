# @martelo/dsh-llm-key-rotation

Rotação de chaves de API por folga para o DeepSeek Harness, portada do
llama-studio (PR #249: `src/nim.rs` + medidor `apiUse2`).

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

## Configuração (YAML Cordis)

```yaml
- name: '@martelo/dsh-llm-key-rotation'
  config:
    routes:
      nim:
        keys:
          - { ref: NVIDIA_API_KEY_1, rpm: 40 }
          - { ref: NVIDIA_API_KEY_2, rpm: 40, daily: 1000 }
      thinkingmachines:
        keys:
          - { ref: TM_API_KEY_1, rpm: 60 }
          - { ref: TM_API_KEY_2, rpm: 60 }
    onExhausted: wait          # wait (fila) | fail (erro claro)
    waitTimeoutMs: 75000
    defaultCooldownMs: 60000
    credentialCooldownMs: 3600000
```

Monte junto do adaptador da rota (ex.: `dsh-llm-pi-ai` com a rota `nim`
apontando para `https://integrate.api.nvidia.com/v1`).

## API para adaptadores

```ts
ctx.marteloKeyRotation.acquire('nim')            // próxima ref no rodízio, reserva a vaga
await ctx.marteloKeyRotation.acquireAsync('nim') // idem, enfileirando se todas no teto
ctx.marteloKeyRotation.acquire('nim', 'background')
ctx.marteloKeyRotation.currentRef('nim')
ctx.marteloKeyRotation.meter('nim')              // medidor da rota
ctx.marteloKeyRotation.meters()
```

## Limitação conhecida

Os adaptadores atuais do dsh (`llm-pi-ai`, `llm-deepseek-api-key`) resolvem
**uma** `apiKeyEnv` por rota e ainda não consultam este pool na hora de
montar o pedido. O que já funciona sem isso: cooldown por chave, decisão de
retry com troca registrada e medidor. Para a troca valer no fio hoje, monte
uma rota por chave (`nim-1`, `nim-2`, …) e configure o pool com os mesmos
nomes, ou use `acquire()` num adaptador próprio. Quando o upstream abrir o
seam de seleção de credencial por pedido, este plugin passa a alimentá-lo
direto — o núcleo não muda.
