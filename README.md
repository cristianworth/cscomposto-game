# CS Composto

CS Composto é um jogo de associação de palavras para duas pessoas, sem cadastro. O anfitrião cria uma sala e envia o convite para alguém que esteja em outro navegador ou perfil. A partida começa quando a outra pessoa entra.

Em cada uma das cinco rodadas, os dois jogadores partem da mesma palavra e têm 30 segundos para enviar uma associação. Use letras, inclusive Unicode e acentos, sem espaços nem hífens. As iniciais C e S ficam de fora, em maiúsculas ou minúsculas. O segundo envio ou o fim do prazo revela as respostas juntas.

Os dois jogadores têm outros 30 segundos para marcar ou desmarcar a recusa de cada palavra, inclusive a própria. São necessárias duas recusas para rejeitar uma palavra, mesmo se alguém desconectar. Cada resposta aceita vale um ponto. O anfitrião avança a rodada. A próxima base é a resposta aceita do jogador prioritário, a outra resposta aceita ou uma palavra da lista de sementes, nessa ordem. O anfitrião tem prioridade na primeira rodada e os assentos alternam nos turnos seguintes.

A especificação do piloto está no [Issue #1](https://github.com/cristianworth/cscomposto-game/issues/1).

## Rodar localmente

Use Node.js 24. O aplicativo e os testes básicos usam módulos nativos, sem instalação de dependências.

```sh
npm run dev
npm test
```

Abra `http://localhost:3000`. Crie uma sala e abra o convite em outro navegador, perfil ou janela anônima. Envie uma palavra no primeiro navegador e confira que ela só aparece no segundo após a revelação. Marque e desmarque uma recusa, recarregue um dos navegadores e aguarde o resultado da rodada. Confirme que só o anfitrião vê o botão de avanço. Para conferir a retomada, use a mesma origem e o mesmo perfil de cada jogador.

A execução padrão usa armazenamento descartável em memória apenas no servidor local. Reiniciar o processo apaga as salas. O servidor local escuta somente no loopback. Configure `PORT` para usar outra porta.

Os testes básicos exercitam a API com relógio controlado e cobrem os casos de sigilo, validação, prazos, votação, assentos, prioridade, empate e concorrência. O teste opcional de Redis executa os mesmos scripts Lua de produção em uma instância descartável acessível pelo loopback. Com Docker e `redis-cli` disponíveis, inicie uma instância em um terminal e rode os testes em outro.

```sh
docker run --rm -p 127.0.0.1:16379:6379 redis:7-alpine
```

```powershell
$env:REDIS_TEST_PORT = '16379'
npm test
```

Em shells POSIX, rode `REDIS_TEST_PORT=16379 npm test`. Se necessário, defina `REDIS_CLI` com o caminho do executável. O teste usa um banco descartável e remove só a chave da própria sala.

O GitHub Actions exige Node.js 24, Redis descartável e zero testes pulados. Veja o [roteiro de verificação local](docs/verificacao.md) para reproduzir os checks e a jornada em dois perfis, e o [doctor do Orca](docs/orca-doctor.md) para conferir a prontidão de uma revisão independente.

## Armazenamento compartilhado na Vercel

O repositório usa HTML, CSS e JavaScript com funções HTTP Node.js. A região das funções é `iad1`. Para o piloto, use Upstash Redis com região primária N. Virginia (`us-east-1`), sem regiões adicionais de leitura. Os scripts Lua usam a revisão da sala para confirmar a escrita e o relógio do Redis para verificar o prazo na mesma operação atômica. Uma sala aguardando convidado expira após 30 minutos; quando o convidado entra, o prazo passa a ser de 24 horas. As consultas e ações dos jogadores preservam esse TTL.

Configure no Vercel Firewall uma regra de rate limit por IP para `POST /api/game`, por exemplo, 60 requisições por minuto. Esse limite acomoda dois jogadores na mesma rede e reduz o abuso antes de alcançar a função e o Redis.

O prazo de revelação começa no segundo envio válido ou no fim do prazo de entrada. Se ambos os prazos vencerem enquanto os jogadores estiverem offline, a próxima consulta já recebe o resultado.

Depois que o titular aceitar os termos da integração, configure o par `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN` no ambiente da função. O aplicativo também aceita o par `KV_REST_API_URL` e `KV_REST_API_TOKEN`. Para exercitar a mesma configuração localmente, carregue as variáveis no processo e use `npm run dev -- --upstash`. Mantenha os valores fora do Git. Sem um dos pares completos, a API responde com HTTP 503 e `storage_unconfigured`.

O link concede acesso a um assento livre. Envie-o só à pessoa convidada. A credencial de cada assento fica no armazenamento local do navegador e é enviada à função por HTTPS em produção. Trocar de perfil ou limpar os dados do site elimina o acesso àquele assento. Um assento ocupado fica reservado até a sala expirar.

## Confirmar a versão publicada

A rota pública `GET /api/version` retorna apenas o campo `sha` do commit, sem cache. Ela usa `VERCEL_GIT_COMMIT_SHA` quando a Vercel disponibiliza as variáveis de sistema. Para uma publicação via CLI sem metadados Git, configure `CSCOMPOSTO_DEPLOY_SHA` com o SHA completo e verificado do código que será publicado.

Compare o valor do endpoint público com `git rev-parse HEAD` no checkout publicado (ou automatize a checagem com `npm run check:version -- --url <url-do-endpoint>`, que valida HTTP 200, `Cache-Control: no-store` e paridade exata com `--expect-sha` ou com `git rev-parse HEAD` local, aceitando também `--timeout-ms` entre `1` e `2147483647` ms, com padrão de `5000` ms). Depois, teste uma rodada completa com dois contextos de navegador independentes usando a URL da publicação.
