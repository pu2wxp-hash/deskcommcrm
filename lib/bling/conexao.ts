/**
 * Conexão com o Bling (MP1, D2): credenciais pela tela, conectar por OAuth,
 * callback, desconectar e "Trocar de conta".
 *
 *   - Credenciais cifradas com `fn_encrypt_oauth` (via `cifrar`).
 *   - `state` assinado (organização, pessoa, sessão, 10 min) — o mesmo HMAC do
 *     callback da Nuvemshop (`lib/nuvemshop/state.ts`), reaproveitado — e nonce
 *     de uso único em `calendar_oauth_nonces`, queimado ANTES da troca.
 *   - O callback revalida que quem volta ainda é admin aceito da organização.
 *   - Conta do Bling única entre conexões não desconectadas. Outra conta (já
 *     ligada a outra organização, ou reconexão com conta diferente sem "Trocar
 *     de conta") é recusada e SÓ os dois tokens recém-recebidos são revogados.
 *     Nunca `revoke_action`.
 *   - Nada aqui escreve no Bling, exceto POST no `/oauth/*`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { issueState, verifyState, type VerifiedState } from "@/lib/nuvemshop/state";

import {
  chamarToken,
  cifrar,
  comTempoLimite,
  corpoJson,
  credenciaisDa,
  decifrar,
  type DepsDoBling,
  gravarTokens,
  lerConexao,
  revogarToken,
} from "./cliente";
import { enderecosDoBling, TEMPO_LIMITE_MS } from "./constantes";
import { garantirEstado, novaGeracao } from "./estado";
import { empresaSchema } from "./tipos";

export type FalhaDaConexao =
  | "sem_credenciais"
  | "ja_conectada"
  | "nao_admin"
  | "estado_invalido"
  | "troca_do_code"
  | "conta_ilegivel"
  | "conta_de_outra_organizacao"
  | "conta_diferente"
  | "cifra_indisponivel";

export class ErroDaConexao extends Error {
  constructor(readonly codigo: FalhaDaConexao) {
    super(`bling_conexao:${codigo}`);
    this.name = "ErroDaConexao";
  }
}

/** Quem é admin aceito da organização, lido agora no banco (nunca do state). */
export async function ehAdminDaOrganizacao(db: SupabaseClient, orgId: string, userId: string): Promise<boolean> {
  const { data } = await db
    .from("user_organizations")
    .select("role, accepted_at")
    .eq("organization_id", orgId)
    .eq("user_id", userId)
    .maybeSingle();
  const l = data as { role: string; accepted_at: string | null } | null;
  return !!l && l.role === "admin" && !!l.accepted_at;
}

/** Grava (ou troca) as credenciais do aplicativo. Conectada: recusa — desconecte antes. */
export async function salvarCredenciais(db: SupabaseClient, orgId: string, clientId: string, segredo: string): Promise<void> {
  const atual = await lerConexao(db, orgId);
  if (atual && (atual.estado === "conectada" || atual.estado === "precisa_reconectar")) throw new ErroDaConexao("ja_conectada");
  let idCifrado: string;
  let segredoCifrado: string;
  try {
    idCifrado = await cifrar(db, clientId.trim());
    segredoCifrado = await cifrar(db, segredo.trim());
  } catch {
    throw new ErroDaConexao("cifra_indisponivel");
  }
  const agora = new Date().toISOString();
  const { error } = await db.from("bling_conexoes").upsert(
    {
      organization_id: orgId,
      client_id_cifrado: idCifrado,
      client_secret_cifrado: segredoCifrado,
      estado: atual?.estado === "desconectada" ? "desconectada" : "pronta",
      updated_at: agora,
    },
    { onConflict: "organization_id" },
  );
  if (error) throw new Error(`bling_conexoes: ${error.message}`);
}

/** O endereço de autorização do Bling, com `state` assinado. */
export async function enderecoDeAutorizacao(
  db: SupabaseClient,
  orgId: string,
  ator: { userId: string; authSessionId: string },
): Promise<string> {
  const c = await lerConexao(db, orgId);
  if (!c) throw new ErroDaConexao("sem_credenciais");
  const clientId = await decifrar(db, c.client_id_cifrado);
  if (!clientId) throw new ErroDaConexao("sem_credenciais");
  const u = new URL(enderecosDoBling().autorizacao);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", clientId);
  u.searchParams.set("state", issueState(orgId, ator));
  return u.toString();
}

export function conferirState(token: string | null): VerifiedState | null {
  return verifyState(token);
}

/** Queima o nonce do state (uso único). `false` = reutilizado ou indisponível. */
export async function queimarNonce(db: SupabaseClient, s: VerifiedState): Promise<boolean> {
  if (!s.userId) return false;
  const { error } = await db.from("calendar_oauth_nonces").insert({
    nonce: s.nonce,
    organization_id: s.orgId,
    user_id: s.userId,
    expira_em: new Date(s.expMs).toISOString(),
  });
  return !error;
}

/** Lê o id e o nome da empresa do Bling com um token de acesso recém-trocado. */
async function empresaDoToken(deps: Pick<DepsDoBling, "fetch" | "enderecos">, acesso: string): Promise<{ id: string; nome: string | null } | null> {
  const f = deps.fetch ?? fetch;
  const end = deps.enderecos ?? enderecosDoBling();
  try {
    const r = await comTempoLimite(
      f,
      `${end.api}/empresas/me/dados-basicos`,
      { method: "GET", headers: { Authorization: `Bearer ${acesso}`, Accept: "application/json", "enable-jwt": "1" } },
      TEMPO_LIMITE_MS,
    );
    if (!r.ok) return null;
    const p = empresaSchema.safeParse(await corpoJson(r));
    return p.success ? { id: p.data.data.id, nome: p.data.data.nome ?? null } : null;
  } catch {
    return null;
  }
}

export interface ConexaoConcluida {
  empresaId: string;
  empresaNome: string | null;
  trocouDeConta: boolean;
}

/**
 * O callback, depois do state conferido e do nonce queimado: revalida admin,
 * troca o `code`, lê a conta e aplica a unicidade.
 */
export async function concluirConexao(
  deps: DepsDoBling,
  entrada: { orgId: string; userId: string; code: string },
): Promise<ConexaoConcluida> {
  const { db } = deps;
  if (!(await ehAdminDaOrganizacao(db, entrada.orgId, entrada.userId))) throw new ErroDaConexao("nao_admin");
  const c = await lerConexao(db, entrada.orgId);
  const cred = c ? await credenciaisDa(db, c) : null;
  if (!c || !cred) throw new ErroDaConexao("sem_credenciais");

  const t = await chamarToken(deps, cred, { grant_type: "authorization_code", code: entrada.code });
  if (!t.ok) throw new ErroDaConexao("troca_do_code");
  const { token } = t;
  const revogarOsNovos = async () => {
    await revogarToken(deps, cred, token.acesso, "access_token");
    if (token.renovacao) await revogarToken(deps, cred, token.renovacao, "refresh_token");
  };

  const empresa = await empresaDoToken(deps, token.acesso);
  if (!empresa) {
    await revogarOsNovos();
    throw new ErroDaConexao("conta_ilegivel");
  }
  const { data: motivoLinha } = await db.from("bling_conexoes").select("motivo").eq("id", c.id).maybeSingle();
  const emTroca = (motivoLinha as { motivo: string | null } | null)?.motivo === "troca_de_conta";
  if (c.bling_empresa_id && c.bling_empresa_id !== empresa.id && !emTroca) {
    await revogarOsNovos();
    throw new ErroDaConexao("conta_diferente");
  }
  const { data: outra } = await db
    .from("bling_conexoes")
    .select("id")
    .eq("bling_empresa_id", empresa.id)
    .in("estado", ["conectada", "precisa_reconectar"])
    .neq("organization_id", entrada.orgId)
    .limit(1);
  if ((outra ?? []).length > 0) {
    await revogarOsNovos();
    throw new ErroDaConexao("conta_de_outra_organizacao");
  }

  try {
    await gravarTokens(db, c.id, token, {
      estado: "conectada",
      bling_empresa_id: empresa.id,
      bling_empresa_nome: empresa.nome,
      conectado_em: new Date().toISOString(),
      conectado_por: entrada.userId,
      desconectado_em: null,
      motivo: null,
      renovando_ate: null,
      renovacao_estourou_em: null,
    });
  } catch {
    // O índice único parcial pegou uma corrida com outra organização.
    await revogarOsNovos();
    throw new ErroDaConexao("conta_de_outra_organizacao");
  }
  await garantirEstado(db, entrada.orgId);
  return { empresaId: empresa.id, empresaNome: empresa.nome, trocouDeConta: emTroca && c.bling_empresa_id !== empresa.id };
}

/**
 * O que a revogação precisa, lido e decifrado AGORA: credenciais e os dois
 * tokens. A exclusão da organização lê isto ANTES da cascata apagar a linha
 * e revoga depois do commit (`lib/tenants/exclusao.ts`). Nulo quando não há
 * conexão com token.
 */
export interface TokensParaRevogar {
  cred: { clientId: string; segredo: string } | null;
  acesso: string | null;
  renovacao: string | null;
}

export async function inventarioDeTokens(db: SupabaseClient, orgId: string): Promise<TokensParaRevogar | null> {
  const c = await lerConexao(db, orgId);
  if (!c || (!c.access_token_cifrado && !c.refresh_token_cifrado)) return null;
  return {
    cred: await credenciaisDa(db, c),
    acesso: await decifrar(db, c.access_token_cifrado),
    renovacao: await decifrar(db, c.refresh_token_cifrado),
  };
}

/** Revoga o que o inventário leu. Devolve se o Bling aceitou os dois. Nunca `revoke_action`. */
export async function revogarInventario(
  deps: Pick<DepsDoBling, "fetch" | "enderecos">,
  inv: TokensParaRevogar,
): Promise<boolean> {
  if (!inv.cred) return false;
  let ok = true;
  if (inv.acesso) ok = (await revogarToken(deps, inv.cred, inv.acesso, "access_token")) && ok;
  if (inv.renovacao) ok = (await revogarToken(deps, inv.cred, inv.renovacao, "refresh_token")) && ok;
  return ok;
}

/** Revoga os dois tokens desta conexão, sem `revoke_action`. Devolve se o Bling aceitou os dois. */
export async function revogarDaConexao(deps: DepsDoBling, orgId: string): Promise<boolean> {
  const inv = await inventarioDeTokens(deps.db, orgId);
  return inv ? revogarInventario(deps, inv) : true;
}

const SEM_TOKENS = {
  access_token_cifrado: null,
  refresh_token_cifrado: null,
  access_expira_em: null,
  renovando_ate: null,
  renovacao_estourou_em: null,
};

/** Desconectar: revoga no Bling e para. Não apaga nada. */
export async function desconectar(deps: DepsDoBling, orgId: string): Promise<{ revogado: boolean }> {
  const revogado = await revogarDaConexao(deps, orgId);
  const agora = new Date().toISOString();
  const { error } = await deps.db
    .from("bling_conexoes")
    .update({ ...SEM_TOKENS, estado: "desconectada", desconectado_em: agora, motivo: "desconectada_pela_tela", updated_at: agora })
    .eq("organization_id", orgId);
  if (error) throw new Error(`bling_conexoes: ${error.message}`);
  return { revogado };
}

/**
 * "Trocar de conta": revoga os tokens antigos, zera cursores e cache, congela
 * os compradores da conta antiga (seguem contando na classificação, saem do
 * incremental e dos sumidos) e deixa a conexão pronta para conectar a outra.
 */
export async function trocarDeConta(deps: DepsDoBling, orgId: string): Promise<{ revogado: boolean; contaAntiga: string | null }> {
  const c = await lerConexao(deps.db, orgId);
  const contaAntiga = c?.bling_empresa_id ?? null;
  const revogado = await revogarDaConexao(deps, orgId);
  const agora = new Date().toISOString();
  const { error } = await deps.db
    .from("bling_conexoes")
    .update({ ...SEM_TOKENS, estado: "pronta", desconectado_em: agora, motivo: "troca_de_conta", updated_at: agora })
    .eq("organization_id", orgId);
  if (error) throw new Error(`bling_conexoes: ${error.message}`);
  if (contaAntiga) {
    await deps.db
      .from("bling_compradores")
      .update({ congelado: true, updated_at: agora })
      .eq("organization_id", orgId)
      .eq("bling_empresa_id", contaAntiga);
  }
  await garantirEstado(deps.db, orgId);
  await novaGeracao(deps.db, orgId, { cursores: {}, cache: {}, fase: "lendo", ensaio: null, ensaio_desde: null, executando_ate: null });
  return { revogado, contaAntiga };
}
