/**
 * POST /api/v1/integrations/bling/acoes — as ações da tela Integrações › Bling
 * (admin): credenciais, conectar, desconectar, trocar de conta, importar,
 * executar agora, liberar comprador, prévia e envio do "Levar ao funil".
 *
 * A organização vem da sessão; o corpo só escolhe a ação e os parâmetros dela
 * (Zod). Toda ação que muda algo passa por `requireSupportWrite` antes do
 * efeito e audita. As credenciais nunca voltam na resposta nem no log.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { desconectar, enderecoDeAutorizacao, ErroDaConexao, salvarCredenciais, trocarDeConta } from "@/lib/bling/conexao";
import { ORCAMENTO_DO_CRON_MS, TETO_DO_ENVIO } from "@/lib/bling/constantes";
import { enfileirarEnvio, previaDoEnvio } from "@/lib/bling/levar-ao-funil";
import { executarOrganizacao } from "@/lib/bling/motor";
import { confirmarImportacao, liberarComprador } from "@/lib/bling/tela";
import { authenticatedSessionId, requireSupportWrite } from "@/lib/impersonate/support";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const filtroSchema = z.object({
  marcacoes: z.array(z.string().trim().regex(/^mkt(:[a-z0-9_-]{1,40})?$/)).max(10).default([]),
  modo: z.enum(["e", "ou"]).default("e"),
  quantidade: z.number().int().min(1).max(TETO_DO_ENVIO),
});

const acaoSchema = z.discriminatedUnion("acao", [
  z.object({ acao: z.literal("credenciais"), client_id: z.string().trim().min(8).max(200), client_secret: z.string().trim().min(8).max(400) }).strict(),
  z.object({ acao: z.literal("conectar") }).strict(),
  z.object({ acao: z.literal("desconectar") }).strict(),
  z.object({ acao: z.literal("trocar_conta") }).strict(),
  z.object({ acao: z.literal("importar") }).strict(),
  z.object({ acao: z.literal("executar") }).strict(),
  z.object({ acao: z.literal("liberar"), comprador_id: z.string().uuid() }).strict(),
  z.object({ acao: z.literal("previa_do_funil") }).merge(filtroSchema).strict(),
  z.object({ acao: z.literal("levar_ao_funil") }).merge(filtroSchema).strict(),
]);

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "bling" });
  if (!authz.ok) return authz.response;
  const corpo = acaoSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return fail("validation_failed", "Ação inválida.", 422, { requestId, details: corpo.error.flatten() });
  const a = corpo.data;
  const orgId = authz.org.orgId;
  const userId = authz.user.id;
  const db = createAdminClient();

  // A prévia só lê: não precisa da guarda de escrita.
  if (a.acao === "previa_do_funil") {
    const previa = await previaDoEnvio(db, orgId, { marcacoes: a.marcacoes, modo: a.modo }, a.quantidade);
    return ok({ ...previa, entram: previa.entram.length }, { requestId });
  }

  const denied = await requireSupportWrite(orgId);
  if (denied) return denied;
  const deps = { db };

  try {
    switch (a.acao) {
      case "credenciais": {
        await salvarCredenciais(db, orgId, a.client_id, a.client_secret);
        void audit({ action: "bling.credentials_saved", organizationId: orgId, actorUserId: userId, requestId });
        return ok({ salvo: true }, { requestId });
      }
      case "conectar": {
        const url = await enderecoDeAutorizacao(db, orgId, { userId, authSessionId: await authenticatedSessionId() });
        return ok({ url }, { requestId });
      }
      case "desconectar": {
        const r = await desconectar(deps, orgId);
        void audit({ action: "bling.disconnected", organizationId: orgId, actorUserId: userId, requestId, metadata: { revogado: r.revogado } });
        return ok(r, { requestId });
      }
      case "trocar_conta": {
        const r = await trocarDeConta(deps, orgId);
        void audit({
          action: "bling.account_switched",
          organizationId: orgId,
          actorUserId: userId,
          requestId,
          metadata: { revogado: r.revogado, conta_antiga: r.contaAntiga },
        });
        return ok({ revogado: r.revogado }, { requestId });
      }
      case "importar": {
        const mudou = await confirmarImportacao(db, orgId, userId);
        if (!mudou) return fail("conflict", "A importação só pode ser confirmada com o ensaio pronto.", 409, { requestId });
        void audit({ action: "bling.import_confirmed", organizationId: orgId, actorUserId: userId, requestId });
        return ok({ importado: true }, { requestId });
      }
      case "executar": {
        const r = await executarOrganizacao(
          { db, materializacao: { empresasLigadas: (o) => moduloLigado(db, "crm_b2b", o) } },
          orgId,
          new Date(Date.now() + Math.min(ORCAMENTO_DO_CRON_MS, 40_000)),
        );
        if (r.efeito) {
          void audit({
            action: "bling.run_completed",
            organizationId: orgId,
            actorUserId: userId,
            requestId,
            metadata: { fase: r.fase, chamadas: r.chamadas, contagens: r.contagens, manual: true },
          });
        }
        return ok({ fase: r.fase, efeito: r.efeito, chamadas: r.chamadas, erro: r.erro }, { requestId });
      }
      case "liberar": {
        const r = await liberarComprador(db, orgId, a.comprador_id);
        if (r === "nao_encontrado") return fail("not_found", "Comprador ignorado não encontrado.", 404, { requestId });
        if (r === "para_sempre") return fail("conflict", "Este comprador foi anonimizado e não volta.", 409, { requestId });
        void audit({
          action: "bling.buyer_released",
          organizationId: orgId,
          actorUserId: userId,
          requestId,
          resourceType: "bling_comprador",
          resourceId: a.comprador_id,
        });
        return ok({ liberado: true }, { requestId });
      }
      case "levar_ao_funil": {
        const r = await enfileirarEnvio(db, orgId, userId, { marcacoes: a.marcacoes, modo: a.modo }, a.quantidade);
        void audit({
          action: "bling.sent_to_pipeline",
          organizationId: orgId,
          actorUserId: userId,
          requestId,
          resourceType: "bling_envio_ao_funil",
          resourceId: r.id,
          metadata: { marcacoes: a.marcacoes, modo: a.modo, quantidade: a.quantidade, entram: r.previa.entram.length, pulados: r.previa.pulados },
        });
        return ok({ id: r.id, entram: r.previa.entram.length, pulados: r.previa.pulados }, { requestId });
      }
    }
  } catch (e) {
    if (e instanceof ErroDaConexao) return fail("conflict", e.codigo, 409, { requestId, details: { codigo: e.codigo } });
    throw e;
  }
}
