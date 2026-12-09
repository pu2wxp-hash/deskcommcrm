/**
 * POST /api/v1/parceiro/celular/conferir — corpo `{ "tokens": ["XXXXXXXX", …] }`,
 * de 1 a 200, cada um com os 8 caracteres do alfabeto do código.
 *
 * Responde `{ "achados": [ { token, numero, recebido_em } ] }`: só os tokens que
 * têm mensagem anotada nas últimas 24 h, na sessão escolhida. `numero: null` quer
 * dizer que o número do remetente não pôde ser lido. Nunca vai na resposta nome,
 * texto, nem id de mensagem, conversa ou contato.
 *
 * É POST só porque a lista não cabe bem numa URL; é LEITURA, e por isso não chama
 * `requireSupportWrite` (mesma exceção de `../route.ts`).
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { ApiError } from "@/lib/api/types";
import { fail, ok } from "@/lib/api/wrappers";
import {
  conferirTokens,
  confirmacaoValendo,
  TOKENS_POR_CONFERENCIA,
} from "@/lib/confirmacao-por-mensagem/conferencia";
import { FORMATO_DO_TOKEN } from "@/lib/confirmacao-por-mensagem/regra";
import { logger } from "@/lib/logger";
import { validateRequest } from "@/lib/schemas/_validate";

import { abrirPorta } from "../../assinaturas/_porta";
import { BALDE_DO_CELULAR } from "../_balde";

export const dynamic = "force-dynamic";

const corpo = z
  .object({
    tokens: z.array(z.string().regex(FORMATO_DO_TOKEN)).min(1).max(TOKENS_POR_CONFERENCIA),
  })
  .strict();

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const porta = await abrirPorta(req, requestId, BALDE_DO_CELULAR);
  if (!porta.ok) return porta.resposta;

  let tokens: string[];
  try {
    tokens = [...new Set((await validateRequest(corpo, req)).tokens)];
  } catch (err) {
    if (err instanceof ApiError) {
      // Corpo fora do contrato (token fora do alfabeto, lista vazia ou acima de
      // 200) é 400, como a especificação do contrato pede; o `validateRequest`
      // devolveria 422.
      const status = err.status === 422 ? 400 : err.status;
      return fail(err.code, err.message, status, {
        requestId,
        details: err.details as Record<string, unknown> | undefined,
      });
    }
    throw err;
  }

  try {
    const valendo = await confirmacaoValendo(porta.admin);
    const achados = valendo ? await conferirTokens(porta.admin, valendo.config, tokens) : [];
    return ok({ achados }, { requestId, headers: porta.cabecalhos });
  } catch (e) {
    logger.error("parceiro_celular.conferencia_falhou", {
      detalhe: e instanceof Error ? e.message : String(e),
    });
    return fail("internal_error", "Tente de novo em instantes.", 503, { requestId });
  }
}
