/**
 * O portão comum de `GET /api/v1/parceiro/assinaturas` e `POST .../conferir` (F4 §5.3).
 *
 * Ordem, e cada passo antes do seguinte:
 *   1. chave na query string → 400 `auth_in_query_forbidden`, SEM autenticar;
 *   2. recurso nunca ligado → 404 (para quem não ligou, a rota não existe);
 *   3. falhas por IP acima do teto → 429 (é quem tenta adivinhar a chave);
 *   4. chave errada, ou desligada pela tela → 401;
 *   5. consultas acima do teto do balde → 429 (120 por minuto na consulta de
 *      assinaturas; cada rota que reaproveita a porta traz o SEU balde, para uma
 *      não gastar o limite da outra — a confirmação de celular usa 60).
 *
 * O balde de falhas segue o de `/api/v1/tenants/provision`: conta FALHAS, não
 * chamadas, e sem IP não há balde (um sentinela comum juntaria o atacante e o
 * parceiro no mesmo balde). O teto de consultas é um só para a instalação — há uma
 * chave só — e só conta quem já autenticou.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { NextRequest } from "next/server";

import { checkRateLimit, peekRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail } from "@/lib/api/wrappers";
import { chaveConfere, chaveNaQuery, lerConfiguracao, type ConfiguracaoDaConsulta } from "@/lib/cobranca/consulta-de-assinaturas";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { logger } from "@/lib/logger";
import { extractBearer } from "@/lib/mcp/auth";
import { createAdminClient } from "@/lib/supabase/admin";

const FALHAS_POR_MINUTO = 10;
export const CONSULTAS_POR_MINUTO = 120;

/** O balde de consultas de quem passa pela porta. */
export interface BaldeDaPorta {
  nome: string;
  porMinuto: number;
}

export const BALDE_DAS_ASSINATURAS: BaldeDaPorta = { nome: "parceiro_assinaturas:consultas", porMinuto: CONSULTAS_POR_MINUTO };

export type Porta =
  | { ok: true; admin: SupabaseClient; config: ConfiguracaoDaConsulta; cabecalhos: Record<string, string> }
  | { ok: false; resposta: Response };

export async function abrirPorta(
  req: NextRequest,
  requestId: string,
  baldeDeConsultas: BaldeDaPorta = BALDE_DAS_ASSINATURAS,
): Promise<Porta> {
  if (chaveNaQuery(req.nextUrl.searchParams)) {
    return {
      ok: false,
      resposta: fail("auth_in_query_forbidden", "A chave vai no cabeçalho Authorization, nunca na URL.", 400, { requestId }),
    };
  }

  const admin = createAdminClient();
  let config: ConfiguracaoDaConsulta;
  try {
    config = await lerConfiguracao(admin);
  } catch (e) {
    logger.error("parceiro_assinaturas.configuracao_ilegivel", { detalhe: e instanceof Error ? e.message : String(e) });
    return { ok: false, resposta: fail("internal_error", "Tente de novo em instantes.", 503, { requestId }) };
  }
  if (config.estado === "nunca") return { ok: false, resposta: fail("not_found", "Not found.", 404, { requestId }) };

  const ip = ipDoCliente(req.headers);
  const balde = ip === null ? null : `parceiro_assinaturas:falha:ip:${ip}`;
  if (balde !== null && (await peekRateLimit(balde, 60)) >= FALHAS_POR_MINUTO) {
    return { ok: false, resposta: fail("rate_limited", "Too many requests.", 429, { requestId, headers: { "Retry-After": "60" } }) };
  }

  const recebida = extractBearer(req.headers.get("authorization"));
  if (config.estado !== "ligada" || config.hash === null || !chaveConfere(recebida, config.hash)) {
    if (balde !== null) await checkRateLimit(balde, FALHAS_POR_MINUTO, 60);
    return { ok: false, resposta: fail("unauthenticated", "Credencial inválida.", 401, { requestId }) };
  }

  const teto = await checkRateLimit(baldeDeConsultas.nome, baldeDeConsultas.porMinuto, 60);
  const cabecalhos = {
    "X-RateLimit-Limit": String(baldeDeConsultas.porMinuto),
    "X-RateLimit-Remaining": String(Math.max(0, baldeDeConsultas.porMinuto - teto.count)),
  };
  if (!teto.allowed) {
    return { ok: false, resposta: fail("rate_limited", "Too many requests.", 429, { requestId, headers: { ...cabecalhos, "Retry-After": "60" } }) };
  }
  return { ok: true, admin, config, cabecalhos };
}
