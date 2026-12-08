"use server";

import { headers } from "next/headers";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { escritaDeAdminOuRecusa } from "@/lib/auth/escritaDeAdminOuRecusa";
import { loadAuthUser } from "@/lib/auth/server";
import {
  LINHA_DA_CONFIRMACAO,
  lerConfiguracaoDaConfirmacao,
  valorDaLinha,
} from "@/lib/confirmacao-por-mensagem/configuracao";
import { normalizar, TAMANHO_MAXIMO_DA_FRASE } from "@/lib/confirmacao-por-mensagem/regra";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Cobrança › Outro sistema — o NÚMERO e a FRASE da confirmação de telefone por
 * mensagem recebida (`lib/confirmacao-por-mensagem/`).
 *
 * Portões iguais aos da consulta de assinaturas (`./consultaDeAssinaturas.ts`), na
 * mesma ordem e antes de olhar a entrada: platform admin com escrita (MFA devido
 * recusa), recusa durante o acompanhamento administrativo, recusa com a cobrança
 * desligada (a aba só existe com ela ligada).
 *
 * A organização NUNCA vem da tela: sai da própria linha da sessão escolhida, e só
 * sessão conectada por QR (WAHA) é aceita.
 */
export type ResultadoDaConfirmacao = { ok: true } | { ok: false; erro: string };

async function portao(): Promise<{ ok: true; userId: string } | { ok: false; erro: string }> {
  const escrita = await escritaDeAdminOuRecusa();
  if (!escrita.ok) {
    return {
      ok: false,
      erro:
        escrita.error === "mfa_required"
          ? "Confirme a verificação em duas etapas."
          : "Esta ação exige acesso completo à instalação.",
    };
  }
  if ((await loadAuthUser())?.support) {
    return {
      ok: false,
      erro: "Saia do acompanhamento administrativo antes de mudar a cobrança da instalação.",
    };
  }
  if (!(await moduloLigado(createAdminClient(), "cobranca"))) {
    return { ok: false, erro: "Ligue a cobrança da instalação antes." };
  }
  return { ok: true, userId: escrita.ctx.user.id };
}

const esquema = z
  .object({
    channel_session_id: z.uuid(),
    frase: z.string().trim().max(TAMANHO_MAXIMO_DA_FRASE),
  })
  .strict();

const FALHOU = "Não foi possível gravar. Tente de novo em instantes.";

export async function salvarConfirmacaoPorMensagem(
  entrada: unknown,
): Promise<ResultadoDaConfirmacao> {
  const p = await portao();
  if (!p.ok) return p;
  const lido = esquema.safeParse(entrada);
  if (!lido.success)
    return {
      ok: false,
      erro: "Escolha um número da lista e escreva a frase com até 80 caracteres.",
    };
  if (normalizar(lido.data.frase).length === 0)
    return { ok: false, erro: "Escreva a frase de confirmação." };

  const admin = createAdminClient();
  const { data: sessao, error: erroDaSessao } = await admin
    .from("channel_sessions")
    .select("id, organization_id, provider")
    .eq("id", lido.data.channel_session_id)
    .maybeSingle();
  if (erroDaSessao) return { ok: false, erro: FALHOU };
  const s = sessao as { id: string; organization_id: string; provider: string | null } | null;
  if (!s || (s.provider ?? "waha") !== "waha")
    return { ok: false, erro: "Escolha um número da lista." };

  const antes = await lerConfiguracaoDaConfirmacao(admin).catch(() => null);
  const depois = {
    organizationId: s.organization_id,
    channelSessionId: s.id,
    frase: lido.data.frase,
  };
  const { error } = await admin.from("platform_config").upsert(
    {
      chave: LINHA_DA_CONFIRMACAO,
      valor: valorDaLinha(depois),
      eh_segredo: false,
      semeado_do_env: false,
      updated_by: p.userId,
    },
    { onConflict: "chave" },
  );
  if (error) return { ok: false, erro: FALHOU };

  const hdrs = await headers();
  await audit({
    action: "platform.numero_de_confirmacao_alterado",
    actorUserId: p.userId,
    resourceType: "confirmacao_por_mensagem",
    resourceId: null,
    requestId: hdrs.get("x-request-id"),
    ip: ipDoCliente(hdrs),
    userAgent: hdrs.get("user-agent"),
    actingAsPlatformAdmin: true,
    metadata: {
      organization_id: depois.organizationId,
      channel_session_id: depois.channelSessionId,
      numero_mudou: antes?.channelSessionId !== depois.channelSessionId,
      frase_mudou: antes?.frase !== depois.frase,
    },
  });
  return { ok: true };
}
