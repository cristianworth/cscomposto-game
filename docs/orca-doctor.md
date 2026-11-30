# Doctor de prontidão do Orca

A coordenação pode referenciar `npm run doctor:orca -- <entrada.local.json>` no item da entrega e chamá-lo antes de abrir uma nova revisão. Use o roteiro de `developer-coordination` para preparar a solicitação e `independent-review` para o parecer sobre o alvo imutável. A escolha de modelo e as regras de primeiro despacho continuam na operação canônica de `model-routing-v1`.

Prepare um arquivo local com o formato abaixo. Os nomes entre ângulos são exemplos a substituir. Caminhos relativos partem do diretório de execução. O caminho de requisitos deve apontar para a solicitação original autocontida com critérios de aceite, escopo e autoridade de leitura. Calcule `sha256` a partir do texto UTF-8, incluindo quebras de linha.

```json
{
  "target": { "agent": "codex", "model": "<id>", "effort": "<esforço>" },
  "checkout": "<checkout isolado limpo>",
  "base": "<SHA integral da base>",
  "head": "<SHA integral do alvo>",
  "requirements": { "path": "<solicitação original>", "sha256": "<SHA-256>" },
  "reviewBot": "Review",
  "routingScript": "<model-routing-v1>/route.mjs",
  "routingInput": "<entrada canônica de plan>",
  "evidence": {
    "catalog": { "status": "pass", "source": "<catálogo da conta e esforço>", "observedAt": "<UTC ISO 8601>" }
  }
}
```

| Campo de evidência | Fonte a conferir |
| --- | --- |
| `catalog` | Catálogo da CLI/conta e lista de esforços conforme a operação de routing. Registre `fail` se o catálogo confirmou a ausência. |
| `eligibility` | A conta selecionada pode usar o modelo e o consumo está coberto pela autorização, sem cobrança extra. |
| `quota` | Limites reais da conta escolhida, conforme o provedor. Quota observada não é reserva. |
| `inference` | Inferência observada no alvo e conta relevantes por uma execução já autorizada. |
| `approval` | Aprovação e confiança para a leitura pelo responsável, com colocação e checkout previstos. |
| `requirements` | Originais autocontidos e acessíveis ao Review no contexto que receberá o trabalho. |
| `return` | Evidência de parecer entregue pelo fluxo Orca ao destinatário relevante. Use `fail` se o caminho falhou e omita se o retorno estiver desconhecido. |

Use `pass` ou `fail` com descrição sanitizada da fonte e horário. Ausência de evidência produz `unknown`. Revalide observações vencidas antes de enviar. O doctor consulta agentes e bots locais, verifica Git e arquivo de requisitos, e chama só `plan` do seletor existente. Mesmo que `plan` ofereça uma alternativa, o doctor avalia o alvo informado. Catálogo, quota e inferência têm diagnósticos próprios. Descobrir Review pelo Orca confirma a presença do destino. A aprovação de acesso e a entrega de um parecer exigem as respectivas evidências.

O resultado JSON contém códigos por verificação. `ready` sai com 0, `blocked` com 1 e `unconfirmed` com 2. O comando roda sem spawn de agente, envio de mensagem, alterações de configuração ou nova inferência. Para exercitar a simulação controlada, use `node --test test/orca-doctor.test.js`. Após a revisão do utilitário, a coordenação pode manter o link para esta página junto da chamada a `plan` em seu roteiro autorizado.
