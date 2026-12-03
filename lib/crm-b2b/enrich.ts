/**
 * Enriquecimento de empresa via BrasilAPI (a Receita).
 *
 * Desde a MP1 (D11.1), a criação e a importação só marcam `pending`; quem chama
 * isto é a fila (`lib/crm-b2b/enrich-fila.ts`, 1 consulta por segundo) e, de forma
 * síncrona, o "Enriquecer" manual da tela.
 *
 *   - **Nada é sobrescrito:** os campos cadastrais vêm sempre da Receita, mas
 *     `phone` e `email` só são preenchidos quando estão vazios, e nunca com `null`.
 *     O que a Receita trouxe e não coube vai para `contatos_extras` (origem
 *     `receita`).
 *   - **Erro transitório** (429, 403 de recusa, 408, 5xx, tempo esgotado, rede):
 *     volta a `pending` com `enrichment_retry_at` crescente.
 *   - **Erro definitivo** (404, CNPJ inválido, resposta incompleta, outro 4xx):
 *     `failed`.
 *   - **Marcação** `enr:cnpj-ativo` / `enr:cnpj-inativo` no contato principal.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { BrasilApiClient, BrasilApiResult } from "@/lib/brasil-api/client";
import { createBrasilApiClient, mapBrasilApiToCompanyFields } from "@/lib/brasil-api/client";
import type { Achado } from "@/lib/crm-b2b/contatos-extras";
import { juntarContatosExtras, telefoneBR, tipoDoTelefone } from "@/lib/crm-b2b/contatos-extras";
import { contatoPrincipalDaEmpresa, MARCAS_DO_ENRIQUECIMENTO, marcarFicha } from "@/lib/crm-b2b/enriquecimento-ficha";
import { formatCnpj, normalizeCnpj } from "@/lib/crm-b2b/normalize";
import { logger } from "@/lib/logger";

type SB = SupabaseClient;

/**
 * A resposta da BrasilAPI traz o quadro de sócios (`qsa`): nome e parte do CPF
 * de gente que não é cliente de ninguém aqui. Nenhuma tela usa, e guardar seria
 * dado pessoal sem finalidade nem caminho de anonimização — sai antes de gravar.
 */
function semSocios(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const { qsa: _qsa, ...resto } = raw as Record<string, unknown>;
  return resto;
}

/** Espera antes da próxima tentativa: 1, 2, 4, 8… minutos, teto de 24 h. */
export function esperaDaTentativa(tentativas: number): number {
  const n = Math.max(1, tentativas);
  return Math.min(60 * 2 ** (n - 1), 24 * 3600);
}

type Falha = Extract<BrasilApiResult, { ok: false }>;

/** Transitório volta à fila; definitivo vira `failed`. */
export function falhaTransitoria(r: Falha): boolean {
  if (r.code === "timeout") return true;
  if (r.code !== "upstream_error") return false;
  if (r.status === undefined) return true; // rede
  return r.status === 429 || r.status === 403 || r.status === 408 || r.status >= 500;
}

/** Recusa da BrasilAPI (conta para a pausa de 1 h depois de 5 seguidas). */
export function falhaEhRecusa(r: Falha): boolean {
  return r.code === "upstream_error" && (r.status === 429 || r.status === 403);
}

export type ResultadoDoEnriquecimento =
  | { status: "completed" }
  | { status: "skipped" }
  | { status: "failed"; error: string }
  | { status: "pending"; error: string; recusa: boolean; retryAfterSec?: number };

/** "ATIVA" na situação cadastral → ativo; qualquer outra situação → inativo. */
export function cnpjAtivo(situacao: string | null | undefined): boolean {
  return (situacao ?? "").trim().toUpperCase() === "ATIVA";
}

export async function enrichCompanyFromBrasilApi(
  supabase: SB,
  opts: {
    organizationId: string;
    companyId: string;
    cnpj?: string | null;
    cliente?: BrasilApiClient;
    agora?: () => Date;
  },
): Promise<ResultadoDoEnriquecimento> {
  const { organizationId, companyId } = opts;
  const agora = opts.agora ?? (() => new Date());

  const { data: row, error: loadErr } = await supabase
    .from("companies")
    .select("id, cnpj, normalized_cnpj, enrichment_status, phone, email, contatos_extras, enrichment_tentativas")
    .eq("organization_id", organizationId)
    .eq("id", companyId)
    .maybeSingle();

  if (loadErr || !row) {
    return { status: "failed", error: loadErr?.message ?? "empresa não encontrada" };
  }
  const atual = row as {
    cnpj: string | null;
    normalized_cnpj: string | null;
    phone: string | null;
    email: string | null;
    contatos_extras: unknown;
    enrichment_tentativas: number | null;
  };

  const normalized = normalizeCnpj(opts.cnpj ?? atual.normalized_cnpj ?? atual.cnpj);
  if (!normalized) {
    await supabase
      .from("companies")
      .update({
        enrichment_status: "failed",
        enrichment_error: "CNPJ inválido para enriquecimento",
        enriched_at: agora().toISOString(),
        enrichment_retry_at: null,
      })
      .eq("organization_id", organizationId)
      .eq("id", companyId);
    return { status: "failed", error: "CNPJ inválido" };
  }

  await supabase
    .from("companies")
    .update({ enrichment_status: "processing", enrichment_error: null })
    .eq("organization_id", organizationId)
    .eq("id", companyId);

  const client = opts.cliente ?? createBrasilApiClient();
  const result = await client.lookupCnpj(normalized);

  if (!result.ok) {
    // Uma falha de enriquecimento NÃO pode trocar o CNPJ formatado pelo valor
    // sem máscara (relato #1937: `33547054000120` no lugar de
    // `33.547.054/0001-20`). O dígito fica em normalized_cnpj.
    const base = { normalized_cnpj: normalized, cnpj: formatCnpj(normalized), enrichment_error: `${result.code}: ${result.message}` };
    if (falhaTransitoria(result)) {
      const tentativas = (atual.enrichment_tentativas ?? 0) + 1;
      const espera = Math.max(esperaDaTentativa(tentativas), result.retryAfterSec ?? 0);
      await supabase
        .from("companies")
        .update({
          ...base,
          enrichment_status: "pending",
          enrichment_tentativas: tentativas,
          enrichment_retry_at: new Date(agora().getTime() + espera * 1000).toISOString(),
        })
        .eq("organization_id", organizationId)
        .eq("id", companyId);
      logger.warn("companies.enrich_retry", {
        organization_id: organizationId,
        company_id: companyId,
        code: result.code,
        status: result.status,
        tentativas,
      });
      return {
        status: "pending",
        error: result.message,
        recusa: falhaEhRecusa(result),
        ...(result.retryAfterSec !== undefined ? { retryAfterSec: result.retryAfterSec } : {}),
      };
    }
    await supabase
      .from("companies")
      .update({ ...base, enrichment_status: "failed", enriched_at: agora().toISOString(), enrichment_retry_at: null })
      .eq("organization_id", organizationId)
      .eq("id", companyId);
    logger.warn("companies.enrich_failed", {
      organization_id: organizationId,
      company_id: companyId,
      code: result.code,
    });
    return { status: "failed", error: result.message };
  }

  const { email: emailDaReceita, phone: foneDaReceita, ...cadastrais } = mapBrasilApiToCompanyFields(result.data) as Record<
    string,
    unknown
  > & { email?: string; phone?: string };
  const raw = result.raw as { ddd_telefone_2?: unknown } | null;
  const achados: Achado[] = [];
  if (foneDaReceita) achados.push({ tipo: "fixo", valor: foneDaReceita, origem: "receita" });
  if (typeof raw?.ddd_telefone_2 === "string" && raw.ddd_telefone_2.trim()) {
    achados.push({ tipo: "fixo", valor: raw.ddd_telefone_2, origem: "receita" });
  }
  if (emailDaReceita) achados.push({ tipo: "email", valor: emailDaReceita, origem: "receita" });
  // O tipo do telefone sai do número: a Receita não diz se é celular.
  for (const a of achados) {
    if (a.tipo !== "fixo") continue;
    const e164 = telefoneBR(a.valor);
    a.tipo = (e164 && tipoDoTelefone(e164)) || "fixo";
  }
  const extras = juntarContatosExtras(atual.contatos_extras, achados, agora());

  const { error: updErr } = await supabase
    .from("companies")
    .update({
      ...cadastrais,
      ...(!atual.email?.trim() && emailDaReceita ? { email: emailDaReceita } : {}),
      ...(!atual.phone?.trim() && foneDaReceita ? { phone: foneDaReceita } : {}),
      ...(extras.mudou ? { contatos_extras: extras.lista } : {}),
      normalized_cnpj: normalized,
      cnpj: formatCnpj(normalized),
      enrichment_status: "completed",
      enrichment_error: null,
      enrichment_retry_at: null,
      enrichment_tentativas: 0,
      enriched_at: agora().toISOString(),
      brasilapi_raw: semSocios(result.raw),
    })
    .eq("organization_id", organizationId)
    .eq("id", companyId);

  if (updErr) {
    return { status: "failed", error: updErr.message };
  }

  const principal = await contatoPrincipalDaEmpresa(supabase, organizationId, companyId);
  if (principal) {
    const ativo = cnpjAtivo(result.data.descricao_situacao_cadastral);
    await marcarFicha(
      supabase,
      organizationId,
      principal.id,
      [ativo ? MARCAS_DO_ENRIQUECIMENTO.cnpjAtivo : MARCAS_DO_ENRIQUECIMENTO.cnpjInativo],
      [ativo ? MARCAS_DO_ENRIQUECIMENTO.cnpjInativo : MARCAS_DO_ENRIQUECIMENTO.cnpjAtivo],
    );
  }
  return { status: "completed" };
}
