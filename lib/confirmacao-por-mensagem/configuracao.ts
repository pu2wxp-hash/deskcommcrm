/**
 * A configuração da confirmação por mensagem: QUAL número recebe as mensagens e
 * QUAL frase as identifica. Escolhida em Cobrança › Outro sistema, pelo painel da
 * plataforma (`app/actions/admin/confirmacaoPorMensagem.ts`).
 *
 * ── Por que uma linha própria de `platform_config` ──────────────────────────
 * As linhas da consulta de assinaturas (`CONSULTA_ASSINATURAS_*`) são da CHAVE:
 * gerar, girar ou desligar a chave reescreve o hash, e misturar o número e a frase
 * ali faria uma ação mexer no que a outra decidiu. Uma linha só, com os três
 * valores juntos, porque eles valem JUNTOS: a sessão escolhida é da organização
 * escolhida, e gravar um sem o outro deixaria uma leitura intermediária incoerente.
 * Sem migration: `platform_config` aceita qualquer chave no formato da CHECK.
 *
 * O valor é um JSON validado na leitura. Linha ausente, ilegível ou fora do
 * formato = não configurada (o desvio não roda e a consulta responde `null`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { TAMANHO_MAXIMO_DA_FRASE } from "./regra";

export const LINHA_DA_CONFIRMACAO = "CONFIRMACAO_POR_MENSAGEM";

const formato = z
  .object({
    organization_id: z.uuid(),
    channel_session_id: z.uuid(),
    frase: z.string().max(TAMANHO_MAXIMO_DA_FRASE),
  })
  .strict();

export interface ConfiguracaoDaConfirmacao {
  organizationId: string;
  channelSessionId: string;
  frase: string;
}

/** O texto que vai em `platform_config.valor`. */
export function valorDaLinha(config: ConfiguracaoDaConfirmacao): string {
  return JSON.stringify({
    organization_id: config.organizationId,
    channel_session_id: config.channelSessionId,
    frase: config.frase,
  });
}

/** Lê do texto da linha; `null` quando não está no formato. */
export function configuracaoDoValor(
  valor: string | null | undefined,
): ConfiguracaoDaConfirmacao | null {
  if (!valor) return null;
  let bruto: unknown;
  try {
    bruto = JSON.parse(valor);
  } catch {
    return null;
  }
  const lido = formato.safeParse(bruto);
  if (!lido.success) return null;
  return {
    organizationId: lido.data.organization_id,
    channelSessionId: lido.data.channel_session_id,
    frase: lido.data.frase,
  };
}

/** `null` = não configurada. LANÇA em erro de banco: quem chama decide se cai fechado. */
export async function lerConfiguracaoDaConfirmacao(
  admin: SupabaseClient,
): Promise<ConfiguracaoDaConfirmacao | null> {
  const { data, error } = await admin
    .from("platform_config")
    .select("valor")
    .eq("chave", LINHA_DA_CONFIRMACAO)
    .maybeSingle();
  if (error)
    throw new Error(`confirmação por mensagem: configuração ilegível (${error.code ?? "?"})`);
  return configuracaoDoValor((data as { valor: string | null } | null)?.valor);
}

/** Um número conectado por QR (WAHA), como a tela de escolha o mostra. */
export interface NumeroConectado {
  channelSessionId: string;
  numero: string | null;
  nome: string | null;
  status: string;
}

/** Os números conectados por QR, agrupados por organização, para o seletor da tela. */
export interface OrganizacaoComNumeros {
  organizationId: string;
  nome: string;
  numeros: NumeroConectado[];
}

/** LANÇA em erro de banco (a página trata como as outras leituras dela). */
export async function numerosConectadosPorQr(
  admin: SupabaseClient,
): Promise<OrganizacaoComNumeros[]> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select(
      "id, organization_id, phone_number, display_name, status, provider, organizations!channel_sessions_organization_id_fkey(display_name)",
    )
    .eq("provider", "waha")
    // canal arquivado não é oferecido (a mesma regra de listSelectableChannels, que é por empresa)
    .is("archived_at", null)
    .order("created_at", { ascending: true });
  if (error) throw new Error(`confirmação por mensagem: números ilegíveis (${error.code ?? "?"})`);
  const grupos = new Map<string, OrganizacaoComNumeros>();
  for (const linha of (data ?? []) as unknown as Array<{
    id: string;
    organization_id: string;
    phone_number: string | null;
    display_name: string | null;
    status: string;
    organizations: { display_name: string | null } | null;
  }>) {
    const grupo = grupos.get(linha.organization_id) ?? {
      organizationId: linha.organization_id,
      nome: linha.organizations?.display_name ?? linha.organization_id,
      numeros: [],
    };
    grupo.numeros.push({
      channelSessionId: linha.id,
      numero: linha.phone_number ? `+${linha.phone_number.replace(/\D/g, "")}` : null,
      nome: linha.display_name,
      status: linha.status,
    });
    grupos.set(linha.organization_id, grupo);
  }
  return [...grupos.values()].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
}

/**
 * A sessão escolhida na tela, conferida no servidor: existe, é WAHA e não está arquivada. A organização sai DAQUI,
 * nunca da tela. `null` = não serve. LANÇA em erro de banco.
 */
export async function sessaoParaConfirmacao(
  admin: SupabaseClient,
  channelSessionId: string,
): Promise<{ id: string; organizationId: string } | null> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select("id, organization_id, provider")
    .eq("id", channelSessionId)
    .is("archived_at", null)
    .maybeSingle();
  if (error) throw new Error(`confirmação por mensagem: sessão ilegível (${error.code ?? "?"})`);
  const s = data as { id: string; organization_id: string; provider: string | null } | null;
  if (!s || (s.provider ?? "waha") !== "waha") return null;
  return { id: s.id, organizationId: s.organization_id };
}
