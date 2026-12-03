/**
 * GET /api/v1/integrations/bling/callback — volta do OAuth do Bling (MP1, D2).
 *
 * Ordem: state assinado → identidade de suporte → nonce queimado ANTES da
 * troca → (em `concluirConexao`) admin revalidado no banco → troca do `code`
 * (vale 30 s) → conta do Bling lida e conferida (única na instalação; outra
 * conta é recusada e só os dois tokens recém-recebidos são revogados) →
 * tokens cifrados. A volta à tela é por PONTE (cookie `sameSite: strict`).
 */
import { type NextRequest, NextResponse } from "next/server";

import { comIdDaRequisicao } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { respostaDePonte } from "@/lib/auth/ponte-de-volta";
import { concluirConexao, conferirState, ErroDaConexao, queimarNonce } from "@/lib/bling/conexao";
import { marcaDaSaida } from "@/lib/branding/saida";
import { env } from "@/lib/env";
import { supportCallbackWriteAllowed } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const TELA = "/app/integrations/bling";

async function voltar(req: NextRequest, consulta: string): Promise<NextResponse> {
  const destino = new URL(`${TELA}?${consulta}`, env.NEXT_PUBLIC_APP_URL || "http://localhost:3000");
  const marca = await marcaDaSaida(null);
  const ponte = respostaDePonte(`${destino.pathname}${destino.search}`, marca.nome, "Voltando para a sua integração…");
  return comIdDaRequisicao(new NextResponse(ponte.body, { status: ponte.status, headers: ponte.headers }), req);
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  const url = new URL(req.url);
  const state = conferirState(url.searchParams.get("state"));
  if (!state || !state.userId) return voltar(req, "erro=estado_invalido");
  const code = url.searchParams.get("code");
  if (!code) {
    // O Bling devolve sem `code` quando a pessoa recusa a autorização.
    return voltar(req, "erro=autorizacao_recusada");
  }
  if (!(await supportCallbackWriteAllowed(state.orgId, state.userId, state.authSessionId))) {
    return voltar(req, "erro=estado_invalido");
  }
  const admin = createAdminClient();
  if (!(await queimarNonce(admin, state))) return voltar(req, "erro=estado_invalido");

  try {
    const r = await concluirConexao({ db: admin }, { orgId: state.orgId, userId: state.userId, code });
    void audit({
      action: r.trocouDeConta ? "bling.account_switched" : "bling.connected",
      organizationId: state.orgId,
      actorUserId: state.userId,
      actorAuthSessionId: state.authSessionId ?? null,
      bypassedRls: true,
      metadata: { bling_empresa_id: r.empresaId },
    });
    return voltar(req, "conectado=1");
  } catch (e) {
    const codigo = e instanceof ErroDaConexao ? e.codigo : "interno";
    if (!(e instanceof ErroDaConexao)) logger.error("bling.callback_falhou", { organizationId: state.orgId, error: String(e) });
    return voltar(req, `erro=${codigo}`);
  }
}
