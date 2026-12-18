# Martelo Web

Provedor de pesquisa para o DeepSeek Harness. Funciona pela ferramenta web_search do DSH, independente do modelo da conversa. Não usa o adaptador de modelos, chaves NVIDIA nem o serviço de pesquisa da DeepSeek.

## Ativar no Desktop

1. Instale o pacote independente ou o bundle Martelo que já o inclui. Use apenas uma dessas formas para evitar registro duplicado.
2. Em **Plug-ins**, abra **Web search and fetch** no grupo oficial.
3. Em pesquisa, selecione **Martelo Web** (martelo-web). Em leitura de URLs, escolha o provedor local **HTTP** (http) se também quiser evitar a API DeepSeek ao abrir links.
4. Salve. A seleção automática do DSH pode continuar preferindo a DeepSeek se você não escolher um provedor.
5. Teste em uma conversa com ferramentas habilitadas. Peça para pesquisar a documentação do Godot e citar três URLs. Confira a ação de pesquisa e as fontes. O modelo precisa ter acesso à ferramenta web_search.

O Martelo não altera as preferências do perfil. Antes de remover o plugin, selecione outro provedor. O HTTP do DSH lê páginas sem executar JavaScript. Para páginas dinâmicas, use o navegador interno em separado.

## Privacidade e limites

A configuração padrão envia a consulta ao Bing RSS. Se não houver resultados utilizáveis ou ocorrer uma falha, a mesma consulta pode ir ao DuckDuckGo HTML. O Martelo não envia o histórico, os cookies de navegação ou as chaves da conta. Não inclua dados sigilosos na consulta. As fontes vêm da web e podem ser imprecisas. Verifique o conteúdo dos links.

Esses serviços públicos não exigem cadastro para o acesso testado, mas podem limitar requisições, bloquear acesso automatizado ou mudar de formato. O plugin não resolve desafios de verificação. Ele respeita a pausa indicada por Retry-After nas respostas 429 e 503. O tempo máximo padrão é 6,5 s por serviço. O cache em memória guarda até 128 conjuntos de resultados durante cinco minutos e é descartado ao descarregar o plugin.

## Instância própria do SearXNG

Configure a entrada martelo-web-search no perfil. A instância precisa aceitar o formato JSON. Informe a URL base por HTTPS ou HTTP no computador local. Com searxngUrl definido, apenas o SearXNG é usado por padrão. A instância usa os motores que você configurou nela.

~~~yaml
config:
  searxngUrl: http://127.0.0.1:8080
  engines: [searxng]
  timeoutMs: 6500
  cacheSeconds: 300
~~~

Para autorizar alternativas públicas depois da sua instância, use engines em ordem, por exemplo [searxng, bing, duckduckgo]. Para usar só o Bing, configure [bing]. Use cacheSeconds igual a 0 para desativar o cache. O limite máximo é 3600 segundos. O parâmetro timeoutMs aceita de 500 a 30000.
