# Sabotagem (F4) — o teste fica vermelho sem o conserto?

Cada linha: a mudança revertida (só ela), a previsão e o que caiu. Restaurado depois de cada uma.

| Conserto revertido | Previsto | Caiu |
|---|---|---|
| `lib/cobranca/sincronizar.ts`: a linha que carimba `pago_pela_primeira_vez_em` | 1 ("pagou uma vez") | 1 — o previsto |
| `app/api/v1/parceiro/assinaturas/_porta.ts`: a recusa de chave na query (`if (false && chaveNaQuery…`) | 4 (as 4 variações de chave na query) | 4 — o previsto |

Comando: `pnpm vitest run lib/cobranca/sincronizar.test.ts app/api/v1/parceiro` → `5 failed | 56 passed (61)`;
restaurado → `61 passed (61)`.
