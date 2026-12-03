/**
 * O que a tela Empresas › Enriquecimento lê e grava (MP1, D11 e D12).
 *
 * `enriquecimento_config` e `enriquecimento_uso` só o servidor lê (sem GRANT a
 * `authenticated`): quem chama passa o cliente ADMIN e a organização resolvida da
 * sessão — nunca do corpo. Nada daqui devolve a chave do Google: da chave, só
 * "configurada" e os 4 últimos caracteres (`estadoDaChaveDeMapas`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { lerContatosExtras, normalizarValor, tipoDoTelefone } from "@/lib/crm-b2b/contatos-extras";
import { TETO_PADRAO_DETAILS, TETO_PADRAO_TEXT_SEARCH } from "@/lib/crm-b2b/enrich-maps";
import { DIAS_PARA_RELER_O_SITE } from "@/lib/crm-b2b/enrich-site-contatos";
import { estadoDaChaveDeMapas } from "@/lib/mapas/credencial";

type SB = SupabaseClient;

/** Por que o Google recusou, na voz de quem configura — a tela traduz. */
export const MENSAGEM_DO_ERRO_DO_MAPS: Record<string, string> = {
  api_desativada:
    "O Google recusou a busca: a Places API (New) não está habilitada nesta chave. No Google Cloud, habilite a \"Places API (New)\" no projeto da chave e, se a chave tiver restrição de API, inclua-a.",
  chave_recusada:
    "O Google recusou a chave: ela é inválida ou tem uma restrição que não inclui a Places API (New). Confira a chave em IA › Provedores › Mapas.",
  cota: "O Google recusou por cota ou faturamento. Confira o faturamento do projeto da chave no Google Cloud.",
  rede: "O Google não respondeu. A próxima rodada tenta de novo.",
  desconhecido: "O Google recusou a busca por um motivo que não reconhecemos. A próxima rodada tenta de novo.",
};

export const configDoEnriquecimentoSchema = z
  .object({
    ligado: z.boolean().optional(),
    teto_text_search: z.number().int().min(0).max(1_000_000).optional(),
    teto_details: z.number().int().min(0).max(1_000_000).optional(),
  })
  .strict()
  .refine((c) => Object.keys(c).length > 0, { message: "Nada a mudar." });
export type MudancaDoEnriquecimento = z.infer<typeof configDoEnriquecimentoSchema>;

export interface PainelDoEnriquecimento {
  ligado: boolean;
  teto_text_search: number;
  teto_details: number;
  chave: { configurada: boolean; ultimos4: string | null };
  maps_ultimo_erro: { motivo: string; mensagem: string; detalhe: string | null; em: string | null } | null;
  uso: { mes: string; text_search_pro: number; place_details_enterprise: number };
  filas: { receita: number; maps: number; site: number };
  receita_pausada_ate: string | null;
}

function mesAtual(agora: Date): string {
  const sp = new Date(agora.toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
  return `${sp.getFullYear()}-${String(sp.getMonth() + 1).padStart(2, "0")}-01`;
}

/** O pedaço do construtor que as contagens usam (o tipo inteiro estoura a profundidade do tsc). */
interface Contagem {
  eq(c: string, v: unknown): Contagem;
  is(c: string, v: null): Contagem;
  not(c: string, op: string, v: unknown): Contagem;
  neq(c: string, v: unknown): Contagem;
  or(expr: string): Contagem;
  then<R>(ok: (v: { count: number | null; error: unknown }) => R): Promise<R>;
}

function contar(db: SB, org: string): Contagem {
  return db.from("companies").select("id", { count: "exact", head: true }).eq("organization_id", org) as unknown as Contagem;
}

const SEM_MEI =
  ["brasilapi_raw->>opcao_pelo_mei.is.null,brasilapi_raw->>opcao_pelo_mei.neq.true", "brasilapi_raw->>codigo_natureza_juridica.is.null,brasilapi_raw->>codigo_natureza_juridica.neq.2135"] as const;

export async function lerPainelDoEnriquecimento(db: SB, org: string, agora = new Date()): Promise<PainelDoEnriquecimento> {
  const relerAntes = new Date(agora.getTime() - DIAS_PARA_RELER_O_SITE * 24 * 3600 * 1000).toISOString();
  const [cfg, uso, chave, receita, maps, site, inst] = await Promise.all([
    db
      .from("enriquecimento_config")
      .select("ligado, teto_text_search, teto_details, maps_ultimo_erro, maps_ultimo_erro_detalhe, maps_ultimo_erro_em")
      .eq("organization_id", org)
      .maybeSingle(),
    db.from("enriquecimento_uso").select("sku, quantidade").eq("organization_id", org).eq("mes", mesAtual(agora)),
    estadoDaChaveDeMapas(db, org).catch(() => ({ configurada: false, ultimos4: null })),
    contar(db, org).eq("enrichment_status", "pending"),
    contar(db, org).eq("enrichment_status", "completed").is("maps_estado", null).or(SEM_MEI[0]).or(SEM_MEI[1]),
    contar(db, org)
      .not("website", "is", null)
      .neq("website", "")
      .not("enrichment_status", "in", "(pending,processing)")
      .or(`site_consultado_em.is.null,site_consultado_em.lt.${relerAntes}`)
      .or(SEM_MEI[0])
      .or(SEM_MEI[1]),
    db.from("enriquecimento_instalacao").select("receita_pausada_ate").eq("id", 1).maybeSingle(),
  ]);
  const c = (cfg.data ?? null) as {
    ligado: boolean;
    teto_text_search: number;
    teto_details: number;
    maps_ultimo_erro: string | null;
    maps_ultimo_erro_detalhe: string | null;
    maps_ultimo_erro_em: string | null;
  } | null;
  const usado: Record<string, number> = { text_search_pro: 0, place_details_enterprise: 0 };
  for (const l of (uso.data ?? []) as { sku: string; quantidade: number }[]) usado[l.sku] = l.quantidade;
  const pausada = (inst.data as { receita_pausada_ate: string | null } | null)?.receita_pausada_ate ?? null;
  return {
    ligado: c?.ligado === true,
    teto_text_search: c?.teto_text_search ?? TETO_PADRAO_TEXT_SEARCH,
    teto_details: c?.teto_details ?? TETO_PADRAO_DETAILS,
    chave: { configurada: chave.configurada, ultimos4: chave.ultimos4 },
    maps_ultimo_erro: c?.maps_ultimo_erro
      ? {
          motivo: c.maps_ultimo_erro,
          mensagem: MENSAGEM_DO_ERRO_DO_MAPS[c.maps_ultimo_erro] ?? MENSAGEM_DO_ERRO_DO_MAPS.desconhecido!,
          detalhe: c.maps_ultimo_erro_detalhe,
          em: c.maps_ultimo_erro_em,
        }
      : null,
    uso: { mes: mesAtual(agora), text_search_pro: usado.text_search_pro!, place_details_enterprise: usado.place_details_enterprise! },
    filas: { receita: receita.count ?? 0, maps: maps.count ?? 0, site: site.count ?? 0 },
    receita_pausada_ate: pausada && Date.parse(pausada) > agora.getTime() ? pausada : null,
  };
}

/** Grava o interruptor e os tetos. Audita `companies.enrichment_toggled` com o que mudou (nada sensível). */
export async function gravarConfigDoEnriquecimento(
  db: SB,
  orgId: string,
  ator: string,
  mudanca: MudancaDoEnriquecimento,
  requestId: string,
): Promise<void> {
  const { error } = await db
    .from("enriquecimento_config")
    .upsert({ organization_id: orgId, ...mudanca, alterado_por: ator, updated_at: new Date().toISOString() }, { onConflict: "organization_id" });
  if (error) throw new Error(`gravação do enriquecimento falhou: ${error.message}`);
  void audit({
    organizationId: orgId,
    actorUserId: ator,
    action: "companies.enrichment_toggled",
    resourceType: "enriquecimento_config",
    // A linha de `enriquecimento_config` é a da organização: o uuid dela é a chave.
    resourceId: orgId,
    requestId,
    bypassedRls: true,
    metadata: { ...mudanca },
  });
}

// ─── Copiar um contato encontrado para a ficha (D11.5) ───────────────────────

export const copiarParaFichaSchema = z
  .object({
    contact_id: z.string().uuid(),
    tipo: z.enum(["whatsapp", "celular", "fixo", "email"]),
    valor: z.string().trim().min(3).max(320),
  })
  .strict();

export type ResultadoDaCopia =
  | { ok: true; onde: "telefone_principal" | "telefone_extra" | "email" }
  | { ok: false; status: number; codigo: string; mensagem: string };

/**
 * Copia UM item de `contatos_extras` para a ficha de um contato da empresa.
 * O item tem de estar na lista da empresa (nada de valor arbitrário pelo corpo),
 * e o contato, ligado à empresa (por `company_id` ou pela pessoa).
 * Telefone: vira o principal se a ficha não tem; senão entra em `contact_phones`.
 * E-mail: só se a ficha não tem (não sobrescreve).
 */
export async function copiarContatoExtraParaFicha(
  db: SB,
  org: string,
  empresaId: string,
  entrada: z.infer<typeof copiarParaFichaSchema>,
): Promise<ResultadoDaCopia> {
  const valor = normalizarValor(entrada.tipo, entrada.valor);
  if (!valor) return { ok: false, status: 422, codigo: "validation_failed", mensagem: "Valor fora da forma para o tipo." };
  const { data: empresa } = await db
    .from("companies")
    .select("id, contatos_extras")
    .eq("organization_id", org)
    .eq("id", empresaId)
    .maybeSingle();
  if (!empresa) return { ok: false, status: 404, codigo: "not_found", mensagem: "Empresa não encontrada." };
  const item = lerContatosExtras((empresa as { contatos_extras: unknown }).contatos_extras).find(
    (i) => i.tipo === entrada.tipo && i.valor === valor,
  );
  if (!item) return { ok: false, status: 404, codigo: "not_found", mensagem: "Este contato não está entre os encontrados da empresa." };

  const { data: contato } = await db
    .from("contacts")
    .select("id, company_id, person_id, phone_number, email")
    .eq("organization_id", org)
    .eq("id", entrada.contact_id)
    .is("is_merged_into", null)
    .maybeSingle();
  const ficha = contato as { id: string; company_id: string | null; person_id: string | null; phone_number: string | null; email: string | null } | null;
  if (!ficha) return { ok: false, status: 404, codigo: "not_found", mensagem: "Contato não encontrado." };
  let ligado = ficha.company_id === empresaId;
  if (!ligado && ficha.person_id) {
    const { data: vinculo } = await db
      .from("company_people")
      .select("id")
      .eq("organization_id", org)
      .eq("company_id", empresaId)
      .eq("person_id", ficha.person_id)
      .limit(1);
    ligado = (vinculo ?? []).length > 0;
  }
  if (!ligado) return { ok: false, status: 422, codigo: "validation_failed", mensagem: "Este contato não está ligado à empresa." };

  if (item.tipo === "email") {
    if (ficha.email?.trim()) return { ok: false, status: 409, codigo: "conflict", mensagem: "A ficha já tem e-mail; edite a ficha para trocar." };
    const { error } = await db.from("contacts").update({ email: valor }).eq("organization_id", org).eq("id", ficha.id).is("email", null);
    if (error) return { ok: false, status: 500, codigo: "internal_error", mensagem: error.message };
    return { ok: true, onde: "email" };
  }

  const rotulo = `${item.tipo === "whatsapp" ? "WhatsApp" : item.tipo === "celular" ? "Celular" : "Fixo"} ${item.origem === "receita" ? "da Receita" : item.origem === "maps" ? "do Maps" : "do site"}`;
  if (!ficha.phone_number) {
    const { error } = await db
      .from("contacts")
      .update({ phone_number: valor, phone_type: tipoDoTelefone(valor), phone_whatsapp: item.tipo === "whatsapp" ? "sim" : "nao_sei" })
      .eq("organization_id", org)
      .eq("id", ficha.id)
      .is("phone_number", null);
    if (!error) return { ok: true, onde: "telefone_principal" };
    if (error.code === "23505") return { ok: false, status: 409, codigo: "conflict", mensagem: "Este número já está em outra ficha." };
    return { ok: false, status: 500, codigo: "internal_error", mensagem: error.message };
  }
  if (ficha.phone_number === valor) return { ok: false, status: 409, codigo: "conflict", mensagem: "A ficha já tem este número." };
  const { error } = await db.from("contact_phones").insert({
    organization_id: org,
    contact_id: ficha.id,
    phone_number: valor,
    tipo: tipoDoTelefone(valor) ?? "outro",
    whatsapp: item.tipo === "whatsapp" ? "sim" : "nao_sei",
    rotulo,
    origem: "enriquecimento",
  });
  if (!error) return { ok: true, onde: "telefone_extra" };
  if (error.code === "23505") return { ok: false, status: 409, codigo: "conflict", mensagem: "Este número já está nesta ou em outra ficha." };
  return { ok: false, status: 500, codigo: "internal_error", mensagem: error.message };
}
