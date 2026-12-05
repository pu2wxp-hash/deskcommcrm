/**
 * GET /api/v1/parceiro/assinaturas?desde=<ISO>&limite=<1..200>&cursor=<opaco>
 *
 * "Consulta de assinaturas por outro sistema" (F4 §5.3), contrato versão 1: o que
 * mudou na cobrança das empresas desde `desde`, para o sistema parceiro aplicar.
 * Só leitura, com a chave da INSTALAÇÃO (`csa_…`, nunca `dsk_`) no `Authorization`.
 * O portão (chave, 404/401/429) mora em `./_porta.ts`; o retrato, em
 * `lib/cobranca/consulta-de-assinaturas.ts`; a leitura, na função SQL
 * `fn_parceiro_assinaturas_desde` (migration 9502).
 *
 * Só sai no "desde" empresa cujo dono tem a identidade do provedor do pacote
 * (minimização): cliente só deste CRM nunca vai ao parceiro. Ordem e cursor por
 * (atualizado_em, id); com `cursor`, o `desde` é ignorado.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import {
  LIMITE_MAXIMO,
  LIMITE_PADRAO,
  emitirCursor,
  lerCursor,
  lerPlanos,
  registrarConsulta,
  retratoDaLinha,
  type LinhaDoRetrato,
  type PosicaoDoCursor,
} from "@/lib/cobranca/consulta-de-assinaturas";
import { logger } from "@/lib/logger";

import { abrirPorta } from "./_porta";

export const dynamic = "force-dynamic";

const consulta = z.object({
  desde: z.iso.datetime({ offset: true }).optional(),
  limite: z.coerce.number().int().min(1).max(LIMITE_MAXIMO).optional(),
  cursor: z.string().min(1).max(400).optional(),
});

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const porta = await abrirPorta(req, requestId);
  if (!porta.ok) return porta.resposta;
  const { admin, config, cabecalhos } = porta;

  const lida = consulta.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!lida.success) {
    return fail("validation_failed", "Parâmetros inválidos.", 400, { requestId, details: z.flattenError(lida.error).fieldErrors });
  }
  const { desde, limite = LIMITE_PADRAO, cursor } = lida.data;
  let posicao: PosicaoDoCursor | null = null;
  if (cursor !== undefined) {
    posicao = lerCursor(cursor);
    if (posicao === null) return fail("invalid_cursor", "Cursor inválido.", 400, { requestId });
  }

  const { data, error } = await admin.rpc("fn_parceiro_assinaturas_desde", {
    p_provedor: config.provedor,
    p_desde: posicao === null ? (desde ?? null) : null,
    p_apos_em: posicao?.em ?? null,
    p_apos_id: posicao?.id ?? null,
    // Uma a mais, para saber se há próxima página sem uma segunda leitura.
    p_limite: limite + 1,
    p_ids: null,
  });
  if (error) {
    logger.error("parceiro_assinaturas.leitura_falhou", { codigo: error.code ?? null });
    return fail("internal_error", "Tente de novo em instantes.", 503, { requestId });
  }
  const linhas = (data ?? []) as LinhaDoRetrato[];
  const pagina = linhas.slice(0, limite);
  const temMais = linhas.length > limite;
  const ultima = pagina.at(-1);

  let planos;
  try {
    planos = await lerPlanos(admin);
  } catch (e) {
    logger.error("parceiro_assinaturas.planos_ilegiveis", { detalhe: e instanceof Error ? e.message : String(e) });
    return fail("internal_error", "Tente de novo em instantes.", 503, { requestId });
  }

  await registrarConsulta(admin, config.ultima, pagina.length);
  return ok(
    { planos, empresas: pagina.map((l) => retratoDaLinha(l, config.provedor)) },
    {
      requestId,
      headers: cabecalhos,
      meta: {
        cursor: temMais && ultima?.atualizado_em ? emitirCursor({ em: ultima.atualizado_em, id: ultima.organization_id }) : null,
        has_more: temMais,
      },
    },
  );
}
