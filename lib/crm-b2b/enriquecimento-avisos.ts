/**
 * Avisos do enriquecimento das empresas na Central (MP1, D12), kind
 * `enriquecimento_aviso`.
 *
 * Um item ABERTO por tipo (o título é a chave): repetir atualiza o texto, não
 * empilha. Destino geral: Empresas, só admin (`lib/ai/inbox-destino.ts`). O texto
 * nasce no idioma da organização. Falha ao avisar nunca derruba a execução.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";

export const KIND_DO_AVISO_DE_ENRIQUECIMENTO = "enriquecimento_aviso";

export type AvisoDeEnriquecimento =
  | { tipo: "teto_text_search"; teto: number }
  | { tipo: "teto_details"; teto: number }
  | { tipo: "receita_parada"; ate: string };

type Tipo = AvisoDeEnriquecimento["tipo"];

export const TEXTOS_DOS_AVISOS_DE_ENRIQUECIMENTO: Record<Tipo, { titulo: string; corpo: string; severidade: "warn" | "critical" }> = {
  teto_text_search: {
    titulo: "Enriquecimento: o teto mensal de buscas no Google Maps foi atingido",
    corpo: "As {n} buscas do mês no Google Maps foram usadas. A fila do Maps parou até o mês virar ou até alguém aumentar o teto em Empresas › Enriquecimento. A Receita e a leitura dos sites continuam.",
    severidade: "warn",
  },
  teto_details: {
    titulo: "Enriquecimento: o teto mensal de detalhes no Google Maps foi atingido",
    corpo: "As {n} consultas de detalhes do mês no Google Maps foram usadas. A fila do Maps parou até o mês virar ou até alguém aumentar o teto em Empresas › Enriquecimento. A Receita e a leitura dos sites continuam.",
    severidade: "warn",
  },
  receita_parada: {
    titulo: "Enriquecimento: a fila da Receita parou por 1 hora",
    corpo: "A consulta de CNPJ recusou 5 pedidos seguidos e a fila da Receita foi pausada até {n}. Nada se perdeu: as empresas continuam na fila e a consulta volta sozinha.",
    severidade: "warn",
  },
};

function valorDo(aviso: AvisoDeEnriquecimento): string | number {
  return aviso.tipo === "receita_parada" ? aviso.ate : aviso.teto;
}

function mensagemDoErro(e: unknown): string {
  if (e instanceof Error) return e.message;
  const m = (e as { message?: unknown } | null)?.message;
  return typeof m === "string" ? m : String(e);
}

/** Abre (ou atualiza) um aviso por tipo. Nunca lança. */
export async function avisarEnriquecimento(db: SupabaseClient, orgId: string, aviso: AvisoDeEnriquecimento): Promise<void> {
  const t = TEXTOS_DOS_AVISOS_DE_ENRIQUECIMENTO[aviso.tipo];
  try {
    const idioma = await idiomaDoAviso(db, orgId);
    const title = traduzir(t.titulo, idioma);
    const body = preencher(traduzir(t.corpo, idioma), { n: valorDo(aviso) });
    const { data, error: leitura } = await db
      .from("agent_inbox_items")
      .select("id")
      .eq("organization_id", orgId)
      .eq("kind", KIND_DO_AVISO_DE_ENRIQUECIMENTO)
      .eq("title", title)
      .eq("status", "open")
      .limit(1);
    if (leitura) throw leitura;
    const existente = (data ?? [])[0] as { id: string } | undefined;
    const { error } = existente
      ? await db.from("agent_inbox_items").update({ body }).eq("id", existente.id).eq("organization_id", orgId)
      : await db.from("agent_inbox_items").insert({
          organization_id: orgId,
          kind: KIND_DO_AVISO_DE_ENRIQUECIMENTO,
          severity: t.severidade,
          title,
          body,
          status: "open",
        });
    if (error) throw error;
  } catch (e) {
    logger.error("enriquecimento.aviso_falhou", { organizationId: orgId, tipo: aviso.tipo, error: mensagemDoErro(e) });
  }
}

/** Fecha os avisos abertos destes tipos (a condição passou). Nunca lança. */
export async function resolverAvisosDeEnriquecimento(db: SupabaseClient, orgId: string, tipos: Tipo[]): Promise<void> {
  if (tipos.length === 0) return;
  try {
    const idioma = await idiomaDoAviso(db, orgId);
    const titulos = tipos.map((t) => traduzir(TEXTOS_DOS_AVISOS_DE_ENRIQUECIMENTO[t].titulo, idioma));
    await db
      .from("agent_inbox_items")
      .update({ status: "resolved", resolved_at: new Date().toISOString() })
      .eq("organization_id", orgId)
      .eq("kind", KIND_DO_AVISO_DE_ENRIQUECIMENTO)
      .eq("status", "open")
      .in("title", titulos);
  } catch (e) {
    logger.error("enriquecimento.aviso_resolver_falhou", { organizationId: orgId, error: mensagemDoErro(e) });
  }
}
