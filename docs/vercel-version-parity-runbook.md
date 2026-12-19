# Runbook de paridade de versão na Vercel

Este runbook documenta o procedimento seguro para alinhar a produção na Vercel ao commit esperado da branch `master`, validar a paridade do endpoint público `/api/version` e registrar as evidências necessárias para concluir a [Issue #4](https://github.com/cristianworth/cscomposto-game/issues/4).

> Este documento cobre apenas conferência, promoção autorizada e verificação. Não execute deploy nem altere `package.json` ou o comportamento em tempo de execução durante a conferência.

## 1. Origem do deploy e variáveis de SHA

Antes de promover ou reimplantar na Vercel, confirme a origem exata do deploy vinculado ao domínio de produção (`https://cscomposto-game.vercel.app`):

1. **Projeto e domínio:** identifique o projeto na Vercel vinculado a `cscomposto-game.vercel.app` e confirme em *Settings → Git* e *Deployments* qual repositório e branch estão conectados.
2. **Repositório e branch esperados:** `cristianworth/cscomposto-game`, branch `master`.
3. **Commit esperado:** obtenha o SHA completo (40 caracteres hexadecimais) da ponta verificada da `master` no GitHub ou em um checkout atualizado:
   ```sh
   git fetch origin master
   git rev-parse origin/master
   ```
4. **Como `/api/version` resolve o SHA (`server/http.js`):**
   - A rota `GET /api/version` (exposta por `api/version.js`) consulta, nesta ordem, `VERCEL_GIT_COMMIT_SHA` e `CSCOMPOSTO_DEPLOY_SHA`.
   - `VERCEL_GIT_COMMIT_SHA` é preenchida automaticamente pela Vercel em deploys conectados ao Git.
   - `CSCOMPOSTO_DEPLOY_SHA` é o fallback usado apenas em publicações sem metadados Git (por exemplo, via CLI), devendo conter o SHA completo de 40 caracteres hexadecimais do código publicado.
   - Se nenhuma das duas variáveis tiver um SHA válido de 40 hex, a rota responde HTTP `503` com `{"error":"version_unconfigured"}` e `Cache-Control: no-store`.

## 2. Procedimento seguro de promoção na Vercel

Para alinhar a produção ao commit esperado da `master` sem introduzir alterações fora do fluxo aprovado:

1. **Confirmar CI na `master`:** verifique no GitHub Actions que o workflow pós-merge do commit alvo na `master` concluiu com sucesso antes de promover.
2. **Localizar o deployment correspondente na Vercel:** no painel da Vercel (*Deployments*), encontre o deployment de produção/preview gerado exatamente a partir do repositório `cristianworth/cscomposto-game`, branch `master`, e do commit SHA esperado.
3. **Conferir configuração de ambiente:**
   - Em deploys Git padrão, confirme que `VERCEL_GIT_COMMIT_SHA` corresponde ao commit esperado (e que não há `CSCOMPOSTO_DEPLOY_SHA` desatualizada caso `VERCEL_GIT_COMMIT_SHA` esteja ausente).
   - Confirme que a região da função permanece `iad1` (conforme `vercel.json`) e que as credenciais do Upstash Redis (`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` ou `KV_REST_API_URL` / `KV_REST_API_TOKEN`) estão preservadas no ambiente *Production*.
4. **Promover o deployment autorizado:**
   - Se já existir um deployment pronto e verificado para o SHA esperado da `master`, use **Promote to Production** nesse deployment e aguarde o status *Ready*.
   - Se não houver deployment para o SHA esperado (por exemplo, integração Git pausada ou falha transitória anterior), acione um redeploy/nova publicação a partir do commit exato da `master` — nunca a partir de uma branch paralela ou working tree local suja.
5. **Validar imediatamente após a promoção** usando os comandos da seção seguinte.

## 3. Comandos de verificação (`npm run check:version`)

O script `scripts/check-version-parity.mjs` (executado via `npm run check:version`) faz uma requisição `GET` sem seguir redirecionamentos (`redirect: 'manual'`), valida HTTP `200`, exige `Cache-Control` contendo `no-store`, valida JSON com campo `sha` de 40 caracteres hexadecimais e compara o valor observado com o SHA esperado.

### Contra produção usando o `HEAD` local

Use apenas se o checkout local estiver exatamente no commit esperado da `master`:

```sh
npm run check:version -- --url https://cscomposto-game.vercel.app/api/version
```

### Contra produção informando o SHA esperado explicitamente (recomendado)

```sh
npm run check:version -- --url https://cscomposto-game.vercel.app/api/version --expect-sha <40-hex-sha>
```

### Ajustando o timeout

O timeout padrão é `5000` ms (aceita inteiros de `1` a `2147483647` ms):

```sh
npm run check:version -- --url https://cscomposto-game.vercel.app/api/version --expect-sha <40-hex-sha> --timeout-ms 10000
```

### Saída esperada em caso de sucesso (código `0`)

```text
Version parity OK: <40-hex-sha> matches https://cscomposto-game.vercel.app/api/version (HTTP 200, Cache-Control: no-store).
```

## 4. Critérios de falha, diagnóstico e ação

Em falha, o script imprime `Version parity check failed (<código>): <mensagem>` e sai com código `2` para `invalid_args` ou `1` para os demais códigos de `ParityError` definidos em `scripts/check-version-parity.mjs`.

| Código (`ParityError`) | Significado | Diagnóstico | Ação |
| --- | --- | --- | --- |
| `sha_mismatch` *(divergência de versão / `version_mismatch`)* | O `sha` retornado por `/api/version` difere do `--expect-sha` (ou `HEAD` local). | Produção ainda aponta para deployment antigo, outra branch, ou `CSCOMPOSTO_DEPLOY_SHA` está desatualizada. | Identifique o deployment ativo na Vercel, confirme o SHA na `master` e promova o deployment correto (ou corrija `CSCOMPOSTO_DEPLOY_SHA` se for deploy via CLI). |
| `missing_no_store` | O cabeçalho `Cache-Control` está ausente ou não contém a diretiva `no-store`. | Cache intermediário, proxy ou regra de cabeçalhos sobrescreveu `Cache-Control: no-store` definido em `server/http.js`. | Verifique `vercel.json`, regras de borda/CDN e a resposta direta de `/api/version`; não confie em resultado cacheado até restaurar `no-store`. |
| `timeout` | A conexão ou a leitura do corpo excedeu `--timeout-ms`. | Latência elevada, cold start prolongado ou indisponibilidade de rede entre o cliente e a Vercel. | Repita a checagem com `--timeout-ms` maior (ex.: `10000`) e verifique o status da Vercel e logs da função. |
| `unexpected_status` | A resposta HTTP não foi `200` (inclui `3xx`, `405`, `500`, `503`). | `503` com `version_unconfigured` indica ausência de `VERCEL_GIT_COMMIT_SHA` e `CSCOMPOSTO_DEPLOY_SHA` válidas; `3xx` indica redirecionamento no endpoint. | Inspecione o corpo/status com `curl -i https://cscomposto-game.vercel.app/api/version`, ajuste a URL ou configure o SHA no ambiente da Vercel. |
| `network_error` | Falha de rede ao conectar ou ler o corpo da resposta. | DNS, TLS, proxy local ou queda de conectividade. | Verifique conectividade local e tente novamente. |
| `invalid_json` / `invalid_payload` / `invalid_sha` | O corpo não é JSON, não é um objeto JSON ou não traz `sha` com 40 hex. | Rota errada (ex.: página HTML em vez de `/api/version`) ou resposta corrompida. | Confirme que `--url` termina em `/api/version` e inspecione a resposta bruta do servidor. |
| `invalid_args` *(exit `2`)* | Argumentos ausentes ou inválidos (`--url`, `--timeout-ms` fora de `1..2147483647`, flag desconhecida). | Erro de sintaxe ao invocar `npm run check:version`. | Rode `npm run check:version -- --help` e corrija os parâmetros. |
| `git_sha_unavailable` / `invalid_expected_sha` | Falha ao ler `git rev-parse HEAD` local ou `--expect-sha` não tem 40 caracteres hex. | Execução fora de um repositório Git válido ou SHA abreviado/malformado passado em `--expect-sha`. | Passe o SHA completo de 40 caracteres hexadecimais via `--expect-sha`. |

## 5. Checklist de evidências para fechar a Issue #4

Após confirmar a paridade em produção, registre um comentário na [Issue #4](https://github.com/cristianworth/cscomposto-game/issues/4) contendo todos os itens abaixo:

- [ ] **Data e hora com fuso BRT:** ex. `DD/MM/AAAA, HHhMM BRT`.
- [ ] **Origem identificada:** projeto Vercel, repositório (`cristianworth/cscomposto-game`), branch (`master`) e commit de origem do deployment ativo em produção.
- [ ] **SHA esperado vs. SHA observado:** ambos os SHAs completos (40 caracteres hexadecimais), confirmando igualdade exata.
- [ ] **Confirmação HTTP e cache:** confirmação de `HTTP 200` e `Cache-Control: no-store` em `https://cscomposto-game.vercel.app/api/version` (junto com a saída de `npm run check:version`).
- [ ] **Referência do deploy:** ID ou URL do deployment promovido na Vercel (quando compartilhável) ou indicação do motivo caso não seja público.
