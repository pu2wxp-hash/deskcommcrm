/**
 * O funil MktPlaces (MP1 D3) e os campos de contato "(Bling)" (D7).
 *
 * É um funil comum, sem automação, de slug `mktplaces`. Já existindo não
 * arquivado, é adotado; existindo arquivado, a integração para e a tela mostra
 * o erro (`FunilArquivado`). A cada fase, a etapa "Selecionado" e os campos são
 * conferidos e recriados se faltarem (autocura).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { MARKETPLACES, ROTULO_DO_MARKETPLACE } from "./classificar";
import { SLUG_DO_FUNIL } from "./constantes";

export class FunilArquivado extends Error {
  constructor() {
    super("funil_arquivado");
    this.name = "FunilArquivado";
  }
}

export const ETAPAS_DO_FUNIL = [
  { slug: "selecionado", name: "Selecionado", is_won: false, is_lost: false },
  { slug: "contatado", name: "Contatado", is_won: false, is_lost: false },
  { slug: "em-conversa", name: "Em conversa", is_won: false, is_lost: false },
  { slug: "recomprou", name: "Recomprou", is_won: true, is_lost: false },
  { slug: "sem-interesse", name: "Sem interesse", is_won: false, is_lost: true },
] as const;

export const VOCABULARIO_DO_FUNIL = { lead: "Comprador", deal: "Compra", won: "Recomprou", lost: "Sem interesse" };

/** Os campos de contato da D7, na ordem da tabela. */
export const CAMPOS_DO_BLING = [
  { key: "bling_total_gasto", label: "Total gasto (Bling)", type: "currency", escopo: "contato" },
  { key: "bling_compras", label: "Compras (Bling)", type: "number", escopo: "contato" },
  { key: "bling_pedidos", label: "Pedidos (Bling)", type: "number", escopo: "contato" },
  { key: "bling_ticket_medio", label: "Ticket médio (Bling)", type: "currency", escopo: "contato" },
  { key: "bling_primeira_compra", label: "Primeira compra (Bling)", type: "text", escopo: "contato" },
  { key: "bling_ultima_compra", label: "Última compra (Bling)", type: "text", escopo: "contato" },
  {
    key: "bling_marketplaces",
    label: "Marketplaces (Bling)",
    type: "multiselect",
    escopo: "contato",
    options: MARKETPLACES.map((m) => ({ value: ROTULO_DO_MARKETPLACE[m], label: ROTULO_DO_MARKETPLACE[m] })),
  },
  { key: "bling_contas", label: "Contas (Bling)", type: "text", escopo: "contato" },
  { key: "bling_produtos", label: "Produtos mais comprados (Bling)", type: "text", escopo: "contato" },
  { key: "bling_apelido", label: "Apelido no marketplace (Bling)", type: "text", escopo: "contato" },
  { key: "bling_email_repasse", label: "E-mail de repasse (Bling)", type: "text", escopo: "contato" },
] as const;

export interface FunilDoBling {
  pipelineId: string;
  selecionadoId: string;
  /** Algo foi criado ou consertado nesta chamada. */
  criouAlgo: boolean;
}

/** Cria, adota ou conserta o funil MktPlaces. */
export async function garantirFunil(db: SupabaseClient, orgId: string): Promise<FunilDoBling> {
  let criouAlgo = false;
  const { data: existente, error } = await db
    .from("crm_pipelines")
    .select("id, is_archived, settings, vocabulary")
    .eq("organization_id", orgId)
    .eq("slug", SLUG_DO_FUNIL)
    .maybeSingle();
  if (error) throw new Error(`crm_pipelines: ${error.message}`);
  let funil = existente as { id: string; is_archived: boolean; settings: Record<string, unknown> | null; vocabulary: unknown } | null;
  if (funil?.is_archived) throw new FunilArquivado();

  if (!funil) {
    const { data: ultimos } = await db
      .from("crm_pipelines")
      .select("position")
      .eq("organization_id", orgId)
      .order("position", { ascending: false })
      .limit(1);
    const ultima = Number((ultimos as { position: number }[] | null)?.[0]?.position ?? 0);
    const { data: criado, error: e2 } = await db
      .from("crm_pipelines")
      .insert({
        organization_id: orgId,
        name: "MktPlaces",
        slug: SLUG_DO_FUNIL,
        description: "Compradores dos marketplaces lidos do Bling",
        position: ultima + 1000,
        is_default: false,
        vocabulary: VOCABULARIO_DO_FUNIL,
        settings: { fields: CAMPOS_DO_BLING },
      })
      .select("id, is_archived, settings, vocabulary")
      .single();
    if (e2) {
      if (e2.code === "23505") return garantirFunil(db, orgId);
      throw new Error(`crm_pipelines insert: ${e2.message}`);
    }
    funil = criado as unknown as typeof funil;
    criouAlgo = true;
  }
  const pipelineId = funil!.id;

  // Campos: os que faltam voltam; os do usuário ficam.
  const settings = (funil!.settings && typeof funil!.settings === "object" ? funil!.settings : {}) as Record<string, unknown>;
  const atuais = Array.isArray(settings.fields) ? (settings.fields as { key?: string }[]) : [];
  const chaves = new Set(atuais.map((f) => f.key));
  const faltam = CAMPOS_DO_BLING.filter((c) => !chaves.has(c.key));
  if (faltam.length > 0) {
    await db
      .from("crm_pipelines")
      .update({ settings: { ...settings, fields: [...atuais, ...faltam] } })
      .eq("organization_id", orgId)
      .eq("id", pipelineId);
    criouAlgo = true;
  }

  // Etapas: confere "Selecionado"; funil novo ganha as cinco.
  const { data: etapas } = await db
    .from("crm_stages")
    .select("id, slug, position, is_archived")
    .eq("organization_id", orgId)
    .eq("pipeline_id", pipelineId);
  const lista = ((etapas ?? []) as { id: string; slug: string; position: number; is_archived: boolean }[]).filter((e) => !e.is_archived);
  if (lista.length === 0) {
    const { error: e3 } = await db.from("crm_stages").insert(
      ETAPAS_DO_FUNIL.map((e, i) => ({ organization_id: orgId, pipeline_id: pipelineId, ...e, position: (i + 1) * 1000 })),
    );
    if (e3) throw new Error(`crm_stages insert: ${e3.message}`);
    criouAlgo = true;
  } else if (!lista.some((e) => e.slug === "selecionado")) {
    const menor = Math.min(...lista.map((e) => Number(e.position)));
    const { error: e4 } = await db.from("crm_stages").insert({
      organization_id: orgId,
      pipeline_id: pipelineId,
      ...ETAPAS_DO_FUNIL[0],
      position: menor - 1000,
    });
    if (e4) throw new Error(`crm_stages insert: ${e4.message}`);
    criouAlgo = true;
  }
  const { data: sel } = await db
    .from("crm_stages")
    .select("id")
    .eq("organization_id", orgId)
    .eq("pipeline_id", pipelineId)
    .eq("slug", "selecionado")
    .eq("is_archived", false)
    .maybeSingle();
  const selecionadoId = (sel as { id: string } | null)?.id;
  if (!selecionadoId) throw new Error("crm_stages: etapa Selecionado não apareceu");

  const { data: est } = await db.from("bling_estado").select("pipeline_id").eq("organization_id", orgId).maybeSingle();
  if ((est as { pipeline_id: string | null } | null)?.pipeline_id !== pipelineId) {
    await db.from("bling_estado").update({ pipeline_id: pipelineId }).eq("organization_id", orgId);
  }
  return { pipelineId, selecionadoId, criouAlgo };
}
