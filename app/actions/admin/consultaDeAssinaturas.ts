"use server";

import { headers } from "next/headers";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { escritaDeAdminOuRecusa } from "@/lib/auth/escritaDeAdminOuRecusa";
import { provedoresDoAdmin } from "@/lib/auth/provedores-proprios";
import { loadAuthUser } from "@/lib/auth/server";
import { desligar, gerarChave, gravarHash, gravarProvedor, lerConfiguracao } from "@/lib/cobranca/consulta-de-assinaturas";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Cobrança › Outro sistema — a configuração da CONSULTA DE ASSINATURAS POR OUTRO
 * SISTEMA (F4 §5.2): gerar a chave (mostrada uma vez), escolher o provedor do pacote
 * e desligar.
 *
 * ── Portões, nesta ordem e antes de olhar a entrada ─────────────────────────
 * `escritaDeAdminOuRecusa()` (platform admin com escrita; quem não é platform admin
 * vai para `/admin/forbidden`, que é o 403 desta superfície; MFA devido recusa),
 * recusa durante o acompanhamento administrativo e recusa com o módulo de cobrança
 * desligado (a aba só existe com ele ligado).
 *
 * ── A chave sai daqui uma vez ───────────────────────────────────────────────
 * O texto puro volta só no retorno de `gerarChaveDaConsulta`, para a tela mostrar
 * uma vez. Banco, auditoria e log recebem no máximo o hash — e a auditoria nem ele.
 */
export type ResultadoDaConsulta =
  | { ok: true; chave?: string; estado: "nunca" | "desligada" | "ligada"; provedor: string | null }
  | { ok: false; erro: string };

async function portao(): Promise<{ ok: true; userId: string } | { ok: false; erro: string }> {
  const escrita = await escritaDeAdminOuRecusa();
  if (!escrita.ok) {
    return {
      ok: false,
      erro: escrita.error === "mfa_required" ? "Confirme a verificação em duas etapas." : "Esta ação exige acesso completo à instalação.",
    };
  }
  if ((await loadAuthUser())?.support) {
    return { ok: false, erro: "Saia do acompanhamento administrativo antes de mudar a cobrança da instalação." };
  }
  if (!(await moduloLigado(createAdminClient(), "cobranca"))) {
    return { ok: false, erro: "Ligue a cobrança da instalação antes." };
  }
  return { ok: true, userId: escrita.ctx.user.id };
}

type AcaoDaConsulta =
  | "platform.consulta_assinaturas_chave_gerada"
  | "platform.consulta_assinaturas_desligada"
  | "platform.consulta_assinaturas_provedor_definido";

async function auditar(action: AcaoDaConsulta, ator: string, metadata: Record<string, unknown>): Promise<void> {
  const hdrs = await headers();
  await audit({
    action,
    actorUserId: ator,
    resourceType: "consulta_de_assinaturas",
    resourceId: null,
    requestId: hdrs.get("x-request-id"),
    ip: ipDoCliente(hdrs),
    userAgent: hdrs.get("user-agent"),
    actingAsPlatformAdmin: true,
    metadata,
  });
}

const FALHOU = "Não foi possível gravar. Tente de novo em instantes.";

/** Gera uma chave nova e invalida a anterior. O texto volta uma vez, aqui. */
export async function gerarChaveDaConsulta(): Promise<ResultadoDaConsulta> {
  const p = await portao();
  if (!p.ok) return p;
  const admin = createAdminClient();
  const antes = await lerConfiguracao(admin).catch(() => null);
  const { texto, hash } = gerarChave();
  if (!(await gravarHash(admin, hash, p.userId))) return { ok: false, erro: FALHOU };
  await auditar("platform.consulta_assinaturas_chave_gerada", p.userId, { substituiu_outra: antes?.estado === "ligada" });
  return { ok: true, chave: texto, estado: "ligada", provedor: antes?.provedor ?? null };
}

/** Apaga o hash. A rota passa a responder 401 a qualquer chave. */
export async function desligarConsulta(): Promise<ResultadoDaConsulta> {
  const p = await portao();
  if (!p.ok) return p;
  const admin = createAdminClient();
  const antes = await lerConfiguracao(admin).catch(() => null);
  if (!(await desligar(admin, p.userId))) return { ok: false, erro: FALHOU };
  await auditar("platform.consulta_assinaturas_desligada", p.userId, { estava: antes?.estado ?? null });
  return { ok: true, estado: "desligada", provedor: antes?.provedor ?? null };
}

const esquemaDoProvedor = z.object({ provedor: z.string().regex(/^custom:[a-z0-9-]{2,40}$/) }).strict();

/** O provedor do pacote: um dos `custom:*` cadastrados no servidor de login (F3). */
export async function definirProvedorDoPacote(entrada: unknown): Promise<ResultadoDaConsulta> {
  const p = await portao();
  if (!p.ok) return p;
  const lido = esquemaDoProvedor.safeParse(entrada);
  if (!lido.success) return { ok: false, erro: "Escolha um provedor da lista." };
  const cadastrados = await provedoresDoAdmin();
  if (cadastrados === null) return { ok: false, erro: "Não foi possível ler os provedores no servidor de login agora." };
  if (!cadastrados.some((c) => c.identificador === lido.data.provedor)) return { ok: false, erro: "Escolha um provedor da lista." };
  const admin = createAdminClient();
  if (!(await gravarProvedor(admin, lido.data.provedor, p.userId))) return { ok: false, erro: FALHOU };
  await auditar("platform.consulta_assinaturas_provedor_definido", p.userId, { provedor: lido.data.provedor });
  const depois = await lerConfiguracao(admin).catch(() => null);
  return { ok: true, estado: depois?.estado ?? "nunca", provedor: lido.data.provedor };
}
