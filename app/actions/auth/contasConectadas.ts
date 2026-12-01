"use server";

import { headers } from "next/headers";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { urlDeRetornoDoGoogle } from "@/lib/auth/entrada-com-google";
import { ESCOPOS_DO_PROVEDOR } from "@/lib/auth/provedores-proprios-esquema";
import { emissorDePe, PREFIXO_DO_PROVEDOR, provedorProprio } from "@/lib/auth/provedores-proprios";
import { loadAuthUser, mfaEmDivida } from "@/lib/auth/server";
import { env } from "@/lib/env";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { createClientDeLigacaoDeConta } from "@/lib/supabase/server";

/** Onde a volta da ligação deixa a pessoa: a própria tela de Perfil. */
const VOLTA = "/app/settings/profile";

export type ConectarResultado =
  | { ok: true; url: string }
  | {
      ok: false;
      erro:
        | "sem_sessao"
        | "admin_da_plataforma"
        | "provedor_desconhecido"
        | "ja_conectado"
        | "provedor_indisponivel"
        | "suporte"
        | "mfa_required"
        | "manual_linking_disabled"
        | "erro_inesperado";
    };

export type DesconectarResultado =
  | { ok: true }
  | {
      ok: false;
      erro: "sem_sessao" | "identidade_desconhecida" | "unica_forma" | "suporte" | "mfa_required" | "manual_linking_disabled" | "erro_inesperado";
    };

function codigoDoErro(erro: unknown): string | null {
  const c = (erro as { code?: unknown } | null)?.code;
  return typeof c === "string" ? c : null;
}

async function trilha() {
  const hdrs = await headers();
  return { requestId: hdrs.get("x-request-id"), ip: ipDoCliente(hdrs), userAgent: hdrs.get("user-agent") };
}

/**
 * Perfil › Contas conectadas — "Conectar <nome>" (F3 D4.2).
 *
 * Três coisas, nesta ordem, e nada antes de a sessão estar provada:
 *
 *  1. grava o PEDIDO DE CONEXÃO (`pedidos_de_conexao_de_conta`: esta pessoa, este
 *     provedor, 5 min, uso único) pela SESSÃO — a RLS só deixa gravar o próprio;
 *  2. chama a LIGAÇÃO MANUAL do GoTrue (`linkIdentity`), que devolve a URL do
 *     provedor. Na volta, o GoTrue insere a identidade e a trava do banco
 *     (migration 9510) a aceita porque o pedido existe — e o consome;
 *  3. mantém o cookie de sessão `Strict`: o cliente desta action só deixa `Lax`
 *     o verificador de PKCE (`createClientDeLigacaoDeConta`).
 *
 * Sem `GOTRUE_SECURITY_MANUAL_LINKING_ENABLED=true` no GoTrue, a resposta é
 * `manual_linking_disabled` e a tela diz "A instalação não permite conectar
 * contas".
 *
 * ── Recusas antes do pedido ─────────────────────────────────────────────────
 *
 * - admin da plataforma: a trava do banco o recusaria de qualquer jeito; aqui a
 *   recusa vem antes de mandar a pessoa para fora e de volta para nada;
 * - acompanhamento administrativo (suporte): ligar uma porta de entrada na conta
 *   de outra pessoa não é ato de suporte;
 * - quem TEM segundo fator e não o provou nesta sessão (`mfaEmDivida`): sem isso,
 *   uma sessão roubada ligaria a conta do ladrão no outro sistema e ganharia uma
 *   entrada permanente — o mesmo motivo de desligar o fator exigir `aal2`;
 * - o emissor fora do ar (`emissorDePe`): o GoTrue mandaria a pessoa a uma
 *   página parada, como no §5.4.
 */
export async function conectarProvedor(input: unknown): Promise<ConectarResultado> {
  const forma = z.object({ slug: z.string().max(64) }).safeParse(input);
  if (!forma.success) return { ok: false, erro: "provedor_desconhecido" };

  const supabase = await createClientDeLigacaoDeConta();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, erro: "sem_sessao" };

  const autor = await loadAuthUser();
  if (!autor) return { ok: false, erro: "sem_sessao" };
  if (autor.support) return { ok: false, erro: "suporte" };
  // A mesma pergunta que o `proxy` faz ao banco (`fn_is_platform_admin`), e não a
  // flag do objeto: aqui ela RECUSA (admin da plataforma entra só com senha), não
  // abre atalho de papel. Falha de leitura também recusa — a trava do banco
  // (migration 9510) recusaria do mesmo jeito.
  const { data: ehAdminDaPlataforma, error: erroDoAdmin } = await supabase.rpc("fn_is_platform_admin");
  if (erroDoAdmin || ehAdminDaPlataforma !== false) return { ok: false, erro: "admin_da_plataforma" };
  if (await mfaEmDivida()) return { ok: false, erro: "mfa_required" };

  const provedor = await provedorProprio(forma.data.slug);
  if (!provedor) return { ok: false, erro: "provedor_desconhecido" };
  const identificador = `${PREFIXO_DO_PROVEDOR}${provedor.slug}` as `custom:${string}`;
  if ((user.identities ?? []).some((i) => i.provider === identificador)) return { ok: false, erro: "ja_conectado" };
  if (!(await emissorDePe(provedor))) return { ok: false, erro: "provedor_indisponivel" };

  const { error: erroDoPedido } = await supabase
    .from("pedidos_de_conexao_de_conta")
    .insert({ user_id: user.id, provider: identificador });
  if (erroDoPedido) return { ok: false, erro: "erro_inesperado" };

  const { data, error } = await supabase.auth.linkIdentity({
    provider: identificador,
    options: {
      redirectTo: urlDeRetornoDoGoogle(env.NEXT_PUBLIC_APP_URL, { next: VOLTA, provedor: provedor.slug }),
      scopes: ESCOPOS_DO_PROVEDOR.join(" "),
    },
  });
  if (error || !data?.url) {
    return { ok: false, erro: codigoDoErro(error) === "manual_linking_disabled" ? "manual_linking_disabled" : "erro_inesperado" };
  }

  await audit({
    action: "auth.conexao_de_conta_pedida",
    actorUserId: user.id,
    ...(await trilha()),
    metadata: { provider: identificador },
  });

  return { ok: true, url: data.url };
}

/**
 * Perfil › Contas conectadas — "Desconectar" (F3 §5.7). Só com OUTRA forma de
 * entrar (o GoTrue também recusa a última identidade). Usa o mesmo
 * `DELETE /user/identities` que a ligação manual liga — sem a variável, a tela
 * diz "A instalação não permite conectar contas".
 */
export async function desconectarIdentidade(input: unknown): Promise<DesconectarResultado> {
  const forma = z.object({ identidadeId: z.string().uuid() }).safeParse(input);
  if (!forma.success) return { ok: false, erro: "identidade_desconhecida" };

  const supabase = await createClientDeLigacaoDeConta();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, erro: "sem_sessao" };

  const autor = await loadAuthUser();
  if (!autor) return { ok: false, erro: "sem_sessao" };
  if (autor.support) return { ok: false, erro: "suporte" };
  if (await mfaEmDivida()) return { ok: false, erro: "mfa_required" };

  const identidades = user.identities ?? [];
  const alvo = identidades.find((i) => i.identity_id === forma.data.identidadeId);
  if (!alvo) return { ok: false, erro: "identidade_desconhecida" };
  if (identidades.length < 2) return { ok: false, erro: "unica_forma" };

  const { error } = await supabase.auth.unlinkIdentity(alvo);
  if (error) {
    return { ok: false, erro: codigoDoErro(error) === "manual_linking_disabled" ? "manual_linking_disabled" : "erro_inesperado" };
  }

  await audit({
    action: "auth.conta_desconectada",
    actorUserId: user.id,
    ...(await trilha()),
    metadata: { provider: alvo.provider },
  });
  return { ok: true };
}
