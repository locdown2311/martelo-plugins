# Histórico de versões

## 0.3.19 — 18/12/2026

- O navegador interno compartilha a transmissão do Chromium por aba, descarta quadros antigos e mostra os FPS da prévia. A meta no Desktop é de 60 FPS.
- A prévia libera a captura após 1,5 segundo sem pedidos e usa capturas JPEG individuais se a transmissão falhar.
- A rotação de chaves permanece na versão 0.3.17, sem alterações.

## 0.3.18 — 18/12/2026

- Novo [Martelo Web](packages/web-search/README.md) para o seletor oficial de pesquisa do DSH. A busca usa Bing RSS e DuckDuckGo HTML sem chave ou uma instância própria do SearXNG.
- O bundle inclui o provedor. A seleção é manual e o plugin também pode ser instalado separadamente. A rotação de chaves e os plugins existentes continuam na versão 0.3.17.

## [0.3.17](https://github.com/locdown2311/martelo-plugins/compare/v0.3.16...v0.3.17) — 18/12/2026

- O adaptador informa ao DSH as leituras e gravações de cache que a API reporta, sem duplicar tokens de entrada. A rotação de chaves permanece inalterada.
- O [diagnóstico de cache](packages/llm-key-rotation/README.md) separa métricas ausentes de zero acertos e identifica o modelo de cada requisição.

## [0.3.16](https://github.com/locdown2311/martelo-plugins/compare/v0.3.15...v0.3.16) — 18/12/2026

- Modelos com visão nativa, inclusive Inkling 2 Mini, recebem a imagem diretamente. Se o NIM retornar 503 antes de produzir saída, o Martelo tenta leitura isolada na ordem configurada. Os modelos de texto continuam usando leitores auxiliares.
- O arquivo `~/Martelo/Diagnosticos/visao.log` registra modelo, etapa, tempo e resultado sem salvar o conteúdo da conversa. Veja o [guia de diagnóstico](packages/llm-key-rotation/README.md).
- A rejeição 422 por triagem nunca encaminha a imagem a outro leitor. A opção `allowTextFallback` também controla a continuação textual após rejeição nativa.

## 0.3.15 — 18/12/2026

- Visão auxiliar habilitada no bundle NIM. Cada imagem vai em uma chamada separada ao Nemotron Super VL, com Kimi como segunda opção em falhas temporárias. O modelo principal recebe a descrição textual.
- O cache em memória evita pagar novamente pela mesma leitura durante 30 minutos. Uma rejeição explícita por triagem não aciona outro leitor.
- Em configurações personalizadas, confira o bloco `adapter.vision` no [guia do plugin](packages/llm-key-rotation/README.md).

## [0.3.14](https://github.com/locdown2311/martelo-plugins/compare/v0.3.13...v0.3.14) — 17/12/2026

- O plugin Navegador interno recolhe a barra de abas da conversa após três segundos sem uso. Passe o mouse sobre a marca azul ou use Tab para revelar Chat, Trajetória e Navegador.
- Use o alfinete à direita para manter a barra aberta. Ao desativar o plugin, a barra volta ao formato original. A mudança não exige alterações no DSH.

## 0.3.13 — 17/12/2026

- Navegador interno fecha abas após cinco minutos de inatividade e encerra o processo próprio após a última. O painel agora tem a ação **Encerrar aba**. Controle manual e gravações suspendem a expiração.
- O adaptador NIM recupera o turno depois de HTTP 422 de triagem com imagens. Ele repete uma vez sem as imagens na mesma conta e preserva os anexos locais.
- Para atualizar, recarregue o bundle e reinicie o DSH. Configurações antigas usam o prazo padrão automaticamente.

## [0.3.12](https://github.com/locdown2311/martelo-plugins/compare/177420e...v0.3.12) — 17/12/2026

### NVIDIA NIM

- O Qwen4 35B agora usa apenas `chat_template_kwargs.enable_thinking`. Isso corrige o erro `Invalid request` com raciocínio ligado. O seletor mostra On e Off e mantém o identificador `medium` para sessões anteriores.
- Os 16 modelos do bundle têm perfis de raciocínio, visão e ferramentas. Nove aceitam imagens. Decision e Riva não recebem declarações de ferramentas.
- O adaptador lê os anexos pelo serviço do Harness e preserva a imagem quando uma resposta 429 exige trocar de conta.
- O plugin consulta a janela de contexto no catálogo da NVIDIA e nas fichas do Build. Se a consulta falhar, usa os limites locais. Valores explícitos de `contextWindow` têm prioridade.
- Erros 400 recebidos durante uma transmissão HTTP 200 passam a ser identificados como requisições inválidas.

### Navegador interno

- O painel e o agente usam a mesma aba por conversa. Janelas separadas em modo headless corrigem o timeout na captura de abas em segundo plano.
- O painel mostra o cursor do agente, oferece histórico de navegação e bloqueia novas ações do agente durante o controle manual.
- O clique verifica se o alvo está visível. As ferramentas `browser_hover` e `browser_scroll` permitem abrir menus e rolar a página.
- `browser_screenshot` salva um PNG da área visível ou da página inteira e retorna o caminho local em vez de base64. `browser_record` grava a aba em WebM sem áudio por até dez minutos. O cursor sobreposto pelo painel fica fora dos arquivos.

### Ao atualizar

- Para habilitar o contexto automático em perfis antigos, remova o valor fixo de `contextWindow` dos modelos desejados. Se o esforço salvo não existir mais, selecione uma opção disponível para o modelo.
- As capturas ficam em `~/Martelo/Capturas` no computador que executa o Harness. Use `captureDir` para escolher outra pasta.

Consulte os guias de [modelos NVIDIA](packages/llm-key-rotation/README.md) e do [navegador](packages/browser-interno/README.md).

## [0.3.11](https://github.com/locdown2311/martelo-plugins/commit/177420e) — 17/12/2026

- Inclusão de `qwen/qwen4-35b-a3b` na rota NIM e sincronização da versão dos quatro manifestos.
