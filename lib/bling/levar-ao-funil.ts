/**
 * "Levar ao funil" (MP1 D3): ato HUMANO, pelo caminho normal de criação de
 * negócio (`createLeadHandler`), em fila (`bling_envios_ao_funil`).
 *
 *   - O pedido: marcações (E/OU) e uma quantidade de até 300, escolhidos por
 *     gasto, do maior para o menor.
 *   - Ficam de fora: quem já tem negócio ABERTO em qualquer funil ("já em
 *     atendimento"), quem já tem negócio no MktPlaces (aberto ou fechado) e a
 *     ficha repetida no lote.
 *   - O cron cria até 50 negócios por chamada, na etapa "Selecionado", com
 *     `source = 'bling'` e `external_id = 'bling:contato:<contact_id>'` — a
 *     unicidade do banco segura uma segunda criação.
 *   - Antes de confirmar, a tela mostra quantos entram, quantos são pulados e
 *     quantas regras ativas (automação e follow-up) valem para o funil: o
 *     negócio criado é COMUM e dispara o que um negócio comum dispara.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { createLeadHandler } from "@/app/api/v1/leads/_handler";

import { ENVIOS_POR_CHAMADA, TETO_DO_ENVIO } from "./constantes";
import { fatias, lerTudo } from "./contatos";
import { garantirFunil } from "./funil";

export interface FiltroDoEnvio {
  marcacoes: string[];
  modo: "e" | "ou";
}

export interface Previa {
  entram: string[];
  pulados: { ja_em_atendimento: number; ja_no_funil: number; repetidos: number };
  regras_ativas: { automacoes: number; follow_ups: number };
  candidatos: number;
}

interface Candidato {
  id: string;
  name: string | null;
  custom_fields: Record<string, unknown> | null;
}

function gastoDe(c: Candidato): number {
  const v = Number(c.custom_fields?.bling_total_gasto ?? 0);
  return Number.isFinite(v) ? v : 0;
}

/** As fichas da categoria que casam com as marcações, por gasto decrescente. */
async function candidatos(db: SupabaseClient, orgId: string, filtro: FiltroDoEnvio): Promise<Candidato[]> {
  const marcacoes = filtro.marcacoes.length > 0 ? filtro.marcacoes : ["mkt"];
  const lista = await lerTudo<Candidato>((de, ate) => {
    let q = db
      .from("contacts")
      .select("id, name, custom_fields")
      .eq("organization_id", orgId)
      .eq("is_anonymized", false)
      .is("is_merged_into", null)
      .contains("tags", ["mkt"]);
    q = filtro.modo === "ou" ? q.overlaps("tags", marcacoes) : q.contains("tags", marcacoes);
    return q.order("id").range(de, ate);
  });
  return lista.sort((a, b) => gastoDe(b) - gastoDe(a) || a.id.localeCompare(b.id));
}

/** Os contatos (entre `ids`) que têm negócio com `coluna = valor`. */
async function contatosCom(db: SupabaseClient, orgId: string, ids: string[], coluna: "status" | "pipeline_id", valor: string): Promise<Set<string>> {
  const out = new Set<string>();
  for (const f of fatias(ids)) {
    const { data } = await db.from("crm_leads").select("contact_id").eq("organization_id", orgId).in("contact_id", f).eq(coluna, valor);
    for (const l of (data ?? []) as { contact_id: string | null }[]) if (l.contact_id) out.add(l.contact_id);
  }
  return out;
}

/** Quantas regras ativas valem para negócios criados no funil (aviso da D3). */
export async function regrasAtivas(db: SupabaseClient, orgId: string, pipelineId: string | null): Promise<Previa["regras_ativas"]> {
  const valeParaOFunil = (cfg: unknown) => {
    const p = (cfg as { pipeline_id?: string | null } | null)?.pipeline_id ?? null;
    return !p || p === pipelineId;
  };
  const { data: regras } = await db.from("automation_rules").select("trigger_config").eq("organization_id", orgId).eq("is_active", true);
  const { data: fluxos } = await db.from("followup_flow_pointers").select("trigger_config").eq("organization_id", orgId).eq("status", "active");
  return {
    automacoes: ((regras ?? []) as { trigger_config: unknown }[]).filter((r) => valeParaOFunil(r.trigger_config)).length,
    follow_ups: ((fluxos ?? []) as { trigger_config: unknown }[]).filter((r) => valeParaOFunil(r.trigger_config)).length,
  };
}

/** A prévia: quem entra e quem é pulado, sem criar nada. */
export async function previaDoEnvio(db: SupabaseClient, orgId: string, filtro: FiltroDoEnvio, quantidade: number): Promise<Previa> {
  const qtd = Math.max(1, Math.min(TETO_DO_ENVIO, Math.floor(quantidade)));
  const { data: est } = await db.from("bling_estado").select("pipeline_id").eq("organization_id", orgId).maybeSingle();
  const pipelineId = (est as { pipeline_id: string | null } | null)?.pipeline_id ?? null;
  const todos = await candidatos(db, orgId, filtro);
  const ids = todos.map((c) => c.id);
  const abertos = await contatosCom(db, orgId, ids, "status", "open");
  const noFunil = pipelineId
    ? await contatosCom(db, orgId, ids, "pipeline_id", pipelineId)
    : new Set<string>();
  const pulados = { ja_em_atendimento: 0, ja_no_funil: 0, repetidos: 0 };
  const vistos = new Set<string>();
  const entram: string[] = [];
  for (const c of todos) {
    if (vistos.has(c.id)) {
      pulados.repetidos += 1;
      continue;
    }
    vistos.add(c.id);
    if (noFunil.has(c.id)) pulados.ja_no_funil += 1;
    else if (abertos.has(c.id)) pulados.ja_em_atendimento += 1;
    else if (entram.length < qtd) entram.push(c.id);
  }
  return { entram, pulados, regras_ativas: await regrasAtivas(db, orgId, pipelineId), candidatos: todos.length };
}

/** Põe o pedido na fila. A escolha (por gasto) é congelada no momento do pedido. */
export async function enfileirarEnvio(
  db: SupabaseClient,
  orgId: string,
  pedidoPor: string,
  filtro: FiltroDoEnvio,
  quantidade: number,
): Promise<{ id: string; previa: Previa }> {
  await garantirFunil(db, orgId);
  const previa = await previaDoEnvio(db, orgId, filtro, quantidade);
  const { data, error } = await db
    .from("bling_envios_ao_funil")
    .insert({
      organization_id: orgId,
      pedido_por: pedidoPor,
      filtro,
      quantidade: Math.max(1, Math.min(TETO_DO_ENVIO, Math.floor(quantidade))),
      selecionados: previa.entram,
      pulados: previa.pulados,
    })
    .select("id")
    .single();
  if (error) throw new Error(`bling_envios_ao_funil: ${error.message}`);
  return { id: (data as { id: string }).id, previa };
}

/** Processa a fila: até 50 negócios por chamada. Devolve quantos criou. */
export async function processarFilaDoFunil(db: SupabaseClient, orgId: string): Promise<{ criados: number; envios: string[] }> {
  const { data } = await db
    .from("bling_envios_ao_funil")
    .select("id, pedido_por, selecionados, cursor, criados, pulados")
    .eq("organization_id", orgId)
    .eq("estado", "na_fila")
    .order("created_at", { ascending: true })
    .limit(1);
  const envio = ((data ?? []) as { id: string; pedido_por: string | null; selecionados: string[]; cursor: number; criados: number; pulados: Record<string, number> }[])[0];
  if (!envio) return { criados: 0, envios: [] };
  let funil;
  try {
    funil = await garantirFunil(db, orgId);
  } catch (e) {
    await db.from("bling_envios_ao_funil").update({ estado: "falhou", erro: (e as Error).message }).eq("id", envio.id).eq("organization_id", orgId);
    return { criados: 0, envios: [envio.id] };
  }
  const fatia = envio.selecionados.slice(envio.cursor, envio.cursor + ENVIOS_POR_CHAMADA);
  // Reconfere os pulos na hora de criar: o mundo pode ter mudado desde a fila.
  const abertos = await contatosCom(db, orgId, fatia, "status", "open");
  const noFunil = await contatosCom(db, orgId, fatia, "pipeline_id", funil.pipelineId);
  const { data: nomes } = await db.from("contacts").select("id, name, custom_fields").eq("organization_id", orgId).in("id", fatia);
  const porId = new Map(((nomes ?? []) as Candidato[]).map((c) => [c.id, c]));
  const pulados = { ...envio.pulados };
  let criados = 0;
  for (const contactId of fatia) {
    if (abertos.has(contactId) || noFunil.has(contactId)) {
      const chave = noFunil.has(contactId) ? "ja_no_funil" : "ja_em_atendimento";
      pulados[chave] = (pulados[chave] ?? 0) + 1;
      continue;
    }
    const c = porId.get(contactId);
    const titulo = (c?.name ?? "").trim().length >= 2 ? (c!.name as string).trim().slice(0, 200) : "Comprador";
    try {
      await createLeadHandler(
        db as never,
        {
          organization_id: orgId,
          actor: envio.pedido_por ? { type: "user", id: envio.pedido_por, role: "admin" } : { type: "system", id: "bling" },
          requestId: `bling-funil-${envio.id}`,
        } as never,
        {
          pipeline_id: funil.pipelineId,
          stage_id: funil.selecionadoId,
          title: titulo,
          contact_id: contactId,
          tags: [],
          source: "bling",
          external_id: `bling:contato:${contactId}`,
        } as never,
      );
      criados += 1;
    } catch (e) {
      const msg = (e as Error).message ?? "";
      if (/23505|duplicate|uniq_crm_leads_org_source_external/i.test(msg)) {
        pulados.ja_no_funil = (pulados.ja_no_funil ?? 0) + 1;
        continue;
      }
      throw e;
    }
  }
  const cursor = envio.cursor + fatia.length;
  const terminou = cursor >= envio.selecionados.length;
  await db
    .from("bling_envios_ao_funil")
    .update({
      cursor,
      criados: envio.criados + criados,
      pulados,
      ...(terminou ? { estado: "concluido", concluido_em: new Date().toISOString() } : {}),
    })
    .eq("id", envio.id)
    .eq("organization_id", orgId);
  return { criados, envios: [envio.id] };
}
