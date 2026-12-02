/**
 * POST /api/v1/parceiro/assinaturas/conferir — corpo `{ "ids": ["uuid", …] }`, até 200.
 *
 * A conferência uma a uma da consulta de assinaturas (F4 §5.3): pega o que não deixa
 * data no "desde" — a isenção, que apaga a linha da assinatura, e a empresa apagada,
 * que sai `{ id, apagada: true, lido_em }`. É POST só porque a lista de ids não cabe
 * bem numa URL; é LEITURA, e por isso não chama `requireSupportWrite` (exceção
 * justificada em `tests/unit/suporte-cobertura-de-efeitos.test.ts`, como
 * `tenants/provision`: chave da instalação, sem cookie nem ator).
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { ApiError } from "@/lib/api/types";
import { fail, ok } from "@/lib/api/wrappers";
import { IDS_POR_CONFERENCIA, lerPlanos, registrarConsulta, retratoDaLinha, type LinhaDoRetrato } from "@/lib/cobranca/consulta-de-assinaturas";
import { logger } from "@/lib/logger";
import { validateRequest } from "@/lib/schemas/_validate";

import { abrirPorta } from "../_porta";

export const dynamic = "force-dynamic";

const corpo = z.object({ ids: z.array(z.uuid()).min(1).max(IDS_POR_CONFERENCIA) }).strict();

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const porta = await abrirPorta(req, requestId);
  if (!porta.ok) return porta.resposta;
  const { admin, config, cabecalhos } = porta;

  let ids: string[];
  try {
    ids = [...new Set((await validateRequest(corpo, req)).ids)];
  } catch (err) {
    if (err instanceof ApiError) {
      return fail(err.code, err.message, err.status, { requestId, details: err.details as Record<string, unknown> | undefined });
    }
    throw err;
  }

  const { data, error } = await admin.rpc("fn_parceiro_assinaturas_desde", {
    p_provedor: config.provedor,
    p_desde: null,
    p_apos_em: null,
    p_apos_id: null,
    p_limite: IDS_POR_CONFERENCIA,
    p_ids: ids,
  });
  if (error) {
    logger.error("parceiro_assinaturas.conferencia_falhou", { codigo: error.code ?? null });
    return fail("internal_error", "Tente de novo em instantes.", 503, { requestId });
  }

  let planos;
  try {
    planos = await lerPlanos(admin);
  } catch (e) {
    logger.error("parceiro_assinaturas.planos_ilegiveis", { detalhe: e instanceof Error ? e.message : String(e) });
    return fail("internal_error", "Tente de novo em instantes.", 503, { requestId });
  }

  const linhas = (data ?? []) as LinhaDoRetrato[];
  await registrarConsulta(admin, config.ultima, linhas.length);
  return ok(
    { planos, empresas: linhas.map((l) => retratoDaLinha(l, config.provedor)) },
    { requestId, headers: cabecalhos, meta: { cursor: null, has_more: false } },
  );
}
