/**
 * Avisos da integração com o Bling na Central (MP1, D12), kind `bling_aviso`.
 *
 * Um item ABERTO por tipo de aviso (o título é a chave): repetir o mesmo aviso
 * atualiza o texto, não empilha. Quando a condição passa, `resolverAvisos`
 * fecha o item. Destino geral: a tela do Bling, só admin
 * (`lib/ai/inbox-destino.ts`). O texto nasce no idioma da organização.
 * Falha ao avisar nunca derruba a execução: vai para o log.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import { logger } from "@/lib/logger";

import type { AvisoDoBling } from "./estado";

export const KIND_DO_AVISO = "bling_aviso";

type Tipo = AvisoDoBling["tipo"];

export const TEXTOS_DOS_AVISOS: Record<Tipo, { titulo: string; corpo: string; severidade: "warn" | "error" }> = {
  falhas: {
    titulo: "Bling: a leitura falhou 3 vezes seguidas",
    corpo: "A integração com o Bling falhou {n} vezes seguidas. Abra Integrações › Bling para ver o último erro. A próxima execução tenta de novo.",
    severidade: "error",
  },
  reconectar: {
    titulo: "Bling: a conexão precisa ser refeita",
    corpo: "O Bling recusou a conexão desta organização. Abra Integrações › Bling e conecte de novo. Nada foi apagado; a leitura retoma de onde parou.",
    severidade: "error",
  },
  teto_diario: {
    titulo: "Bling: o limite diário de chamadas foi atingido",
    corpo: "A integração atingiu o limite diário de chamadas ao Bling {n} dias seguidos. A leitura continua no dia seguinte; se o atraso incomodar, revise o teto diário em Integrações › Bling.",
    severidade: "warn",
  },
  sumidos: {
    titulo: "Bling: muitos pedidos sumiram da listagem",
    corpo: "A releitura dos últimos 90 dias não trouxe {n} pedidos que já tinham sido lidos (mais de 2%). Por segurança nada foi marcado como excluído. A próxima passada confere de novo.",
    severidade: "warn",
  },
  loja_pendente: {
    titulo: "Bling: há loja nova esperando classificação",
    corpo: "Apareceu uma loja nova no Bling. Os compradores dela esperam até alguém dizer, em Integrações › Bling, se a loja é marketplace, loja própria ou deve ser ignorada.",
    severidade: "warn",
  },
  ensaio_parado: {
    titulo: "Bling: a importação está esperando confirmação",
    corpo: "A leitura do Bling terminou há mais de 7 dias e o ensaio está pronto, mas a importação para o CRM ainda não foi confirmada. Abra Integrações › Bling para conferir e importar.",
    severidade: "warn",
  },
};

/**
 * A mensagem de um erro para o log. O erro do PostgREST não é `Error`, e
 * `String(e)` gravava "[object Object]" — medido no e2e do MP1.
 */
export function mensagemDoErro(e: unknown): string {
  if (e instanceof Error) return e.message;
  const m = (e as { message?: unknown } | null)?.message;
  return typeof m === "string" ? m : String(e);
}

/** Abre (ou atualiza) um aviso por tipo. */
export async function avisar(db: SupabaseClient, orgId: string, aviso: AvisoDoBling): Promise<void> {
  const t = TEXTOS_DOS_AVISOS[aviso.tipo];
  try {
    const idioma = await idiomaDoAviso(db, orgId);
    const title = traduzir(t.titulo, idioma);
    const body = preencher(traduzir(t.corpo, idioma), { n: aviso.n ?? 0 });
    const { data, error: leitura } = await db
      .from("agent_inbox_items")
      .select("id")
      .eq("organization_id", orgId)
      .eq("kind", KIND_DO_AVISO)
      .eq("title", title)
      .eq("status", "open")
      .limit(1);
    if (leitura) throw leitura;
    const existente = (data ?? [])[0] as { id: string } | undefined;
    const { error } = existente
      ? await db.from("agent_inbox_items").update({ body }).eq("id", existente.id).eq("organization_id", orgId)
      : await db.from("agent_inbox_items").insert({
          organization_id: orgId,
          kind: KIND_DO_AVISO,
          severity: t.severidade,
          title,
          body,
          status: "open",
        });
    if (error) throw error;
  } catch (e) {
    logger.error("bling.aviso_falhou", { organizationId: orgId, tipo: aviso.tipo, error: mensagemDoErro(e) });
  }
}

/** Fecha os avisos abertos destes tipos (a condição passou). */
export async function resolverAvisos(db: SupabaseClient, orgId: string, tipos: Tipo[]): Promise<void> {
  if (tipos.length === 0) return;
  try {
    const idioma = await idiomaDoAviso(db, orgId);
    const titulos = tipos.map((t) => traduzir(TEXTOS_DOS_AVISOS[t].titulo, idioma));
    await db
      .from("agent_inbox_items")
      .update({ status: "resolved", resolved_at: new Date().toISOString() })
      .eq("organization_id", orgId)
      .eq("kind", KIND_DO_AVISO)
      .eq("status", "open")
      .in("title", titulos);
  } catch (e) {
    logger.error("bling.aviso_resolver_falhou", { organizationId: orgId, error: mensagemDoErro(e) });
  }
}
