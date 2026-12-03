# Verificar CS Composto

Use um checkout limpo do commit a verificar, Node.js 24 e Orca Desktop na mesma máquina. Rode os comandos a partir da raiz. O roteiro abre dois perfis isolados e inéditos, com uma sala em memória em um servidor que escuta apenas em `127.0.0.1`. A porta é selecionada pelo sistema.

| Comando | Resultado esperado |
| --- | --- |
| `npm run verify -- launch` | Registra SHA, plataforma e URL local. Imprime o identificador `run-…`. |
| `npm run verify -- doctor run-…` | Confere checkout limpo, SHA completo em `GET /api/version`, `Cache-Control: no-store` e descoberta de perfis no Orca. |
| `npm run verify -- drive run-…` | Cria perfis e percorre a tabela abaixo em dois contextos. Aguarde os cinco prazos naturais de votação. |
| `npm run verify -- evidence run-…` | Exibe o registro JSONL sanitizado em `tmp/game-verification/run-…/evidence.jsonl`. |
| `npm run verify -- cleanup run-…` | Fecha abas, exclui os perfis criados pelo ensaio e espera o encerramento do servidor próprio, preservando o registro. |

Substitua `run-…` pelo identificador impresso. Execute o cleanup inclusive depois de uma falha em `doctor` ou `drive`. Consulte `evidence` de novo para recuperar o resultado da limpeza. O servidor tem limite de 15 minutos. Para refazer a jornada, inicie outro run.

O anfitrião cria uma sala e o convidado entra pelo link. Confira papéis distintos e armazenamento inicialmente vazio. Na primeira rodada, `Céu` deve ser rejeitada. Após o envio de `brisa` e antes da resposta do convidado, a interface desse assento continua na entrada. A consulta autenticada normal do convidado deve retornar `entry`, `ownWord: null` e nenhuma ocorrência de `brisa` ou campo `words`. O segundo envio revela as duas palavras nas duas telas. Durante a votação da primeira rodada, recarregue o convidado e confira a recuperação do assento e do voto. Só o anfitrião pode avançar depois do resultado.

| Rodada | Base | Anfitrião | Convidado | Recusas | Placar |
| --- | --- | --- | --- | --- | --- |
| 1 | vento | brisa | rajada | 2 em rajada | 1–0 |
| 2 | brisa | leveza | aragem | 2 em leveza | 1–1 |
| 3 | aragem | frescor | nuvem | 1 em frescor | 2–2 |
| 4 | frescor | orvalho | névoa | 0 | 3–3 |
| 5 | névoa | neblina | manhã | 0 | 4–4, empate |

O ensaio usa dados sintéticos. O registro contém ações observadas, resultados e limpeza. IDs de abas e perfis ficam em um arquivo auxiliar local. Guarde o SHA e o JSONL na evidência da entrega. Convites e credenciais transitam durante o ensaio e ficam fora do registro. A execução cobre o aplicativo e a API no loopback com memória descartável. Rede externa, Vercel e Upstash ficam fora dessa execução de navegador.

## Checks automatizados

Os testes de API controlam o relógio para prazos e expiração, exercitam concorrência do mesmo turno e verificam as rejeições de assentos. O teste com Redis real cobre os scripts Lua, concorrência entre instâncias, o relógio do Redis e a preservação do TTL. A jornada de navegador observa o fechamento natural da votação e a interação dos dois assentos.

Com um Redis descartável e o cliente de linha de comando disponíveis, configure `REDIS_TEST_PORT` conforme o [README](../README.md#rodar-localmente) e rode:

```sh
npm run test:ci
npm run test:ci -- --failure-fixture
npm run test:ci -- --skip-fixture
```

O primeiro comando deve sair com código 0 e gravar `tmp/ci-tests.tap`. As duas fixtures de harness devem sair com código 1 e gravar arquivos TAP próprios. O CI executa a suíte completa em Ubuntu com um serviço Redis 7 e preserva a saída no log e no artefato `node-redis-test-output`. Consulte os checks do SHA do PR. [Serviço Redis no GitHub Actions](https://docs.github.com/en/actions/tutorials/use-containerized-services/create-redis-service-containers)
