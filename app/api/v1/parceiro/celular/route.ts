/**
 * GET /api/v1/parceiro/celular — `{ "numero_de_confirmacao": "+55…" | null }`.
 *
 * O número para onde a pessoa manda a mensagem de confirmação de telefone
 * (`lib/confirmacao-por-mensagem/`). `null` quando nada está valendo: módulo
 * desligado, número ou frase não escolhidos, sessão fora de `WORKING` ou
 * organização não operante.
 *
 * Mesma porta da consulta de assinaturas (`../assinaturas/_porta.ts`), com balde
 * próprio. Leitura pura: não grava nada, e por isso não chama `requireSupportWrite`
 * (exceção por chave da instalação, sem ator, em
 * `tests/unit/suporte-cobertura-de-efeitos.test.ts`).
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { confirmacaoValendo } from "@/lib/confirmacao-por-mensagem/conferencia";
import { logger } from "@/lib/logger";

import { abrirPorta } from "../assinaturas/_porta";
import { BALDE_DO_CELULAR } from "./_balde";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const porta = await abrirPorta(req, requestId, BALDE_DO_CELULAR);
  if (!porta.ok) return porta.resposta;

  try {
    const valendo = await confirmacaoValendo(porta.admin);
    return ok(
      { numero_de_confirmacao: valendo?.numero ?? null },
      { requestId, headers: porta.cabecalhos },
    );
  } catch (e) {
    logger.error("parceiro_celular.leitura_falhou", {
      detalhe: e instanceof Error ? e.message : String(e),
    });
    return fail("internal_error", "Tente de novo em instantes.", 503, { requestId });
  }
}
