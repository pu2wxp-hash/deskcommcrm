"use server";

import { headers } from "next/headers";

import { audit } from "@/lib/audit";
import { escritaDeAdminOuRecusa } from "@/lib/auth/escritaDeAdminOuRecusa";
import { loadAuthUser } from "@/lib/auth/server";
import {
  invalidarProvedoresProprios,
  provedoresDoAdmin,
  type ProvedorDoAdmin,
} from "@/lib/auth/provedores-proprios";
import { ESCOPOS_DO_PROVEDOR, esquemaDaRemocao, esquemaDoProvedorNovo } from "@/lib/auth/provedores-proprios-esquema";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export type ResultadoDoProvedorDeEntrada =
  | { ok: true; provedores: ProvedorDoAdmin[] }
  | { ok: false; erros: Record<string, string> }
  | { ok: false; erro: string };

/**
 * `/admin/entrar-com-outro-sistema` — cadastrar e remover um PROVEDOR DE ENTRADA
 * PRÓPRIO (OIDC) no GoTrue da instalação (F3 §5.3).
 *
 * ── Portões: os mesmos de `updateAtalhosDoMenu` ─────────────────────────────
 *
 * `escritaDeAdminOuRecusa()` — quem não é platform admin é redirecionado para
 * `/admin/forbidden` (é o 403 desta superfície); platform admin somente leitura
 * ou com MFA devido recebe `{ ok: false, erro }` — e recusa durante o
 * acompanhamento administrativo (`loadAuthUser().support`). Tudo ANTES de olhar
 * a entrada: quem não pode gravar nunca vê as mensagens do validador.
 *
 * ── O segredo não sai daqui ──────────────────────────────────────────────────
 *
 * Vai para o GoTrue (que o guarda cifrado) e para nenhum outro lugar: nem
 * auditoria, nem log, nem retorno. As recusas são frases fixas em português, que
 * não repetem o que foi enviado — o erro do GoTrue repete (`OIDC discovery from
 * "<url>" failed…`) e por isso vai para o log só como status e código. Nada aqui
 * lança com a entrada no corpo, então nada dela chega ao Sentry.
 */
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
  const usuarioAtual = await loadAuthUser();
  if (usuarioAtual?.support) {
    return { ok: false, erro: "Saia do acompanhamento administrativo antes de mudar a entrada da instalação." };
  }
  return { ok: true, userId: escrita.ctx.user.id };
}

function hostDe(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/** Só o que é seguro registrar de um erro do GoTrue: status e código, nunca a mensagem. */
function errosDoGoTrue(erro: unknown): { status: number | null; codigo: string | null } {
  const e = erro as { status?: unknown; code?: unknown } | null;
  return {
    status: typeof e?.status === "number" ? e.status : null,
    codigo: typeof e?.code === "string" ? e.code.slice(0, 64) : null,
  };
}

async function listaRelida(): Promise<ResultadoDoProvedorDeEntrada> {
  const provedores = await provedoresDoAdmin();
  if (provedores === null) return { ok: false, erro: "Gravado, mas não foi possível reler a lista. Recarregue a página." };
  return { ok: true, provedores };
}

export async function adicionarProvedorDeEntrada(input: unknown): Promise<ResultadoDoProvedorDeEntrada> {
  const p = await portao();
  if (!p.ok) return { ok: false, erro: p.erro };

  const forma = esquemaDoProvedorNovo.safeParse(input);
  if (!forma.success) {
    const erros: Record<string, string> = {};
    for (const problema of forma.error.issues) {
      const chave = String(problema.path[0] ?? "formulario");
      erros[chave] ??= problema.message;
    }
    return { ok: false, erros };
  }
  const novo = forma.data;

  const { error } = await createAdminClient().auth.admin.customProviders.createProvider({
    provider_type: "oidc",
    identifier: novo.identificador,
    name: novo.nome,
    client_id: novo.clienteId,
    client_secret: novo.segredo,
    issuer: novo.emissor,
    scopes: [...ESCOPOS_DO_PROVEDOR],
    pkce_enabled: true,
    enabled: true,
  });

  if (error) {
    const { status, codigo } = errosDoGoTrue(error);
    logger.warn("provedores_proprios.criacao_recusada", { status, codigo });
    if (codigo === "conflict") {
      return { ok: false, erros: { identificador: "Já existe um provedor com este identificador." } };
    }
    if (status !== null && status >= 400 && status < 500) {
      return {
        ok: false,
        erro: "O servidor de login não aceitou o provedor. Confira o endereço do outro sistema (ele precisa responder a descoberta OpenID), o id e o segredo.",
      };
    }
    return { ok: false, erro: "Não foi possível falar com o servidor de login agora. Tente de novo em instantes." };
  }

  invalidarProvedoresProprios();
  const hdrs = await headers();
  await audit({
    action: "platform.provedor_entrada_criado",
    actorUserId: p.userId,
    resourceType: "provedor_de_entrada",
    resourceId: null,
    requestId: hdrs.get("x-request-id"),
    ip: ipDoCliente(hdrs),
    userAgent: hdrs.get("user-agent"),
    actingAsPlatformAdmin: true,
    metadata: { identificador: novo.identificador, nome: novo.nome, emissor_host: hostDe(novo.emissor) },
  });

  return listaRelida();
}

export async function removerProvedorDeEntrada(input: unknown): Promise<ResultadoDoProvedorDeEntrada> {
  const p = await portao();
  if (!p.ok) return { ok: false, erro: p.erro };

  const forma = esquemaDaRemocao.safeParse(input);
  if (!forma.success) return { ok: false, erro: "Provedor inválido." };
  const { identificador } = forma.data;

  const { error } = await createAdminClient().auth.admin.customProviders.deleteProvider(identificador);
  if (error) {
    const { status, codigo } = errosDoGoTrue(error);
    logger.warn("provedores_proprios.remocao_recusada", { status, codigo });
    return {
      ok: false,
      erro:
        status === 404
          ? "Este provedor já não existe. Recarregue a página."
          : "Não foi possível falar com o servidor de login agora. Tente de novo em instantes.",
    };
  }

  invalidarProvedoresProprios();
  const hdrs = await headers();
  await audit({
    action: "platform.provedor_entrada_removido",
    actorUserId: p.userId,
    resourceType: "provedor_de_entrada",
    resourceId: null,
    requestId: hdrs.get("x-request-id"),
    ip: ipDoCliente(hdrs),
    userAgent: hdrs.get("user-agent"),
    actingAsPlatformAdmin: true,
    metadata: { identificador },
  });

  return listaRelida();
}
