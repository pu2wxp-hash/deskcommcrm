/**
 * O que o sistema integrado pergunta, por `GET /api/v1/parceiro/celular` e
 * `POST /api/v1/parceiro/celular/conferir`. Só leitura: nada aqui grava.
 *
 * Nunca vai na resposta: nome, texto, id de mensagem, de conversa ou de contato.
 * Do que o desvio anotou, sai só o token, o número do remetente (ou `null`, que
 * quer dizer ilegível) e a hora em que o CRM recebeu a mensagem.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { moduloLigado } from "@/lib/instalacao/modulos";
import { ehOperante } from "@/lib/organizacao/operante";

import { lerConfiguracaoDaConfirmacao, type ConfiguracaoDaConfirmacao } from "./configuracao";
import { CHAVE_DA_ANOTACAO, normalizar, numeroDoRemetente } from "./regra";

/** A janela de busca: o código do sistema integrado vale minutos; 24 h é folga. */
export const JANELA_DA_CONFERENCIA_MS = 24 * 60 * 60 * 1000;
export const TOKENS_POR_CONFERENCIA = 200;
/** Teto de linhas lidas por conferência: o mesmo token repetido não vira leitura sem fim. */
const LINHAS_POR_CONFERENCIA = 1_000;

/**
 * A configuração que está VALENDO agora, ou `null`. Vale quando: o módulo está
 * ligado na instalação, há número e frase escolhidos, a frase não fica vazia
 * depois de normalizada, a sessão é WAHA e está `WORKING`, e a organização dela
 * é operante. Devolve também o número da sessão.
 */
export async function confirmacaoValendo(
  admin: SupabaseClient,
): Promise<{ config: ConfiguracaoDaConfirmacao; numero: string } | null> {
  if (!(await moduloLigado(admin, "confirmacao_por_mensagem"))) return null;
  const config = await lerConfiguracaoDaConfirmacao(admin);
  if (!config || normalizar(config.frase).length === 0) return null;

  const { data: sessao, error: erroDaSessao } = await admin
    .from("channel_sessions")
    .select("status, phone_number, provider")
    .eq("organization_id", config.organizationId)
    .eq("id", config.channelSessionId)
    .is("archived_at", null)
    .maybeSingle();
  if (erroDaSessao)
    throw new Error(`confirmação por mensagem: sessão ilegível (${erroDaSessao.code ?? "?"})`);
  const s = sessao as {
    status: string;
    phone_number: string | null;
    provider: string | null;
  } | null;
  if (!s || s.status !== "WORKING" || (s.provider ?? "waha") !== "waha" || !s.phone_number)
    return null;

  const { data: org, error: erroDaOrg } = await admin
    .from("organizations")
    .select("status")
    .eq("id", config.organizationId)
    .maybeSingle();
  if (erroDaOrg)
    throw new Error(`confirmação por mensagem: organização ilegível (${erroDaOrg.code ?? "?"})`);
  if (!ehOperante((org as { status: string } | null)?.status)) return null;

  const numero = numeroDoRemetente({
    jid: `${s.phone_number.replace(/\D/g, "")}@c.us`,
    telefoneDoEvento: null,
    encaminhada: false,
  });
  return numero ? { config, numero } : null;
}

export interface Achado {
  token: string;
  numero: string | null;
  recebido_em: string;
}

interface LinhaAnotada {
  created_at: string;
  anotacao: { token?: unknown; numero?: unknown } | null;
}

/**
 * Os tokens pedidos que têm mensagem anotada nas últimas 24 h, na sessão e na
 * organização escolhidas. O filtro começa por `(organization_id, direction,
 * sent_at)` para o banco usar `idx_messages_org_direction_sent`. Para o mesmo token
 * em mais de uma mensagem, vale a de menor `created_at`.
 */
export async function conferirTokens(
  admin: SupabaseClient,
  config: ConfiguracaoDaConfirmacao,
  tokens: readonly string[],
  agora: Date = new Date(),
): Promise<Achado[]> {
  if (tokens.length === 0) return [];
  const desde = new Date(agora.getTime() - JANELA_DA_CONFERENCIA_MS).toISOString();
  const { data, error } = await admin
    .from("messages")
    .select(`created_at, anotacao:metadata->${CHAVE_DA_ANOTACAO}`)
    .eq("organization_id", config.organizationId)
    .eq("direction", "inbound")
    .gte("sent_at", desde)
    .eq("channel_session_id", config.channelSessionId)
    .in(`metadata->${CHAVE_DA_ANOTACAO}->>token`, [...tokens])
    .order("created_at", { ascending: true })
    .limit(LINHAS_POR_CONFERENCIA);
  if (error) throw new Error(`confirmação por mensagem: conferência falhou (${error.code ?? "?"})`);

  const pedidos = new Set(tokens);
  const achados = new Map<string, Achado>();
  for (const linha of (data ?? []) as LinhaAnotada[]) {
    const token = typeof linha.anotacao?.token === "string" ? linha.anotacao.token : null;
    if (!token || !pedidos.has(token) || achados.has(token)) continue;
    const numero = typeof linha.anotacao?.numero === "string" ? linha.anotacao.numero : null;
    achados.set(token, { token, numero, recebido_em: new Date(linha.created_at).toISOString() });
  }
  return [...achados.values()];
}
