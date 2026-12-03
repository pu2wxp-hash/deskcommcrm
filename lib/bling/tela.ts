/**
 * A tela Integrações › Bling (MP1, D12): o retrato que ela lê e as ações
 * que ela pede. As rotas (`app/api/v1/integrations/bling/**`) só autenticam,
 * validam e auditam; a regra mora aqui, testável com o banco falso.
 *
 * Nada aqui devolve token, credencial, documento ou CPF. O retrato traz os
 * NOMES dos compradores ignorados (é a lista que a pessoa usa para liberar) e
 * nenhum outro dado pessoal.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { MARKETPLACES, situacaoConta } from "./classificar";
import { lerConexao } from "./cliente";
import { type CacheDoBling, configDaClassificacao, lerEstado, novaGeracao } from "./estado";
import { regrasAtivas } from "./levar-ao-funil";

/** O que a tela mostra. */
export interface RetratoDoBling {
  conexao: {
    estado: string;
    tem_credenciais: boolean;
    empresa_id: string | null;
    empresa_nome: string | null;
    conectado_em: string | null;
    motivo: string | null;
  };
  estado: null | {
    fase: string | null;
    importado_em: string | null;
    ensaio: unknown;
    ensaio_desde: string | null;
    mapa_lojas: Record<string, string>;
    lojas: Array<{ id: string; nome: string | null; tipo: string | null; canal: string }>;
    situacoes_marcadas: Record<string, boolean>;
    situacoes: Array<{ id: number; nome: string | null }>;
    familias: Record<string, string>;
    categorias: Array<{ id: string; nome: string }>;
    faixas: { ticket_baixo: number; ticket_alto: number };
    teto_diario: number;
    uso_dia: string | null;
    uso_chamadas: number;
    bloqueado_dia_desde: string | null;
    falhas_seguidas: number;
    ultimo_erro: string | null;
    ultimo_erro_em: string | null;
    ultima_execucao_em: string | null;
    ultimo_incremental_em: string | null;
  };
  compradores: { total: number; com_ficha: number; ignorados: Array<{ id: string; nome: string | null; motivo: string | null; para_sempre: boolean }> };
  execucoes: Array<{ fase: string; iniciado_em: string; chamadas: number; efeito: boolean; erro: string | null; contagens: Record<string, number> }>;
  envios: Array<{ id: string; estado: string; quantidade: number; criados: number; cursor: number; total: number; pulados: Record<string, number>; created_at: string }>;
  regras_ativas: { automacoes: number; follow_ups: number };
  /**
   * Marcações da categoria (`mkt`, `mkt:*`) que a organização pôs nas listas de
   * contato interno ou de equipe (`settings.crm.internal_contact_tags` e
   * `team_contact_tags`): a IA NÃO atende quem as tem. A tela avisa.
   */
  marcacoes_que_desligam_a_ia: string[];
}

async function contar(q: PromiseLike<{ count: number | null }>): Promise<number> {
  const { count } = await q;
  return count ?? 0;
}

export async function retratoDoBling(db: SupabaseClient, orgId: string): Promise<RetratoDoBling> {
  const c = await lerConexao(db, orgId);
  const { data: extra } = await db
    .from("bling_conexoes")
    .select("bling_empresa_nome, conectado_em, motivo")
    .eq("organization_id", orgId)
    .maybeSingle();
  const x = (extra ?? {}) as { bling_empresa_nome?: string | null; conectado_em?: string | null; motivo?: string | null };
  const e = await lerEstado(db, orgId);
  const cache = (e?.cache ?? {}) as CacheDoBling;
  const mapa = (e?.mapa_lojas ?? {}) as Record<string, string>;
  const idsDeLoja = new Set([...Object.keys(cache.canais ?? {}), ...Object.keys(mapa)]);

  const { data: ignorados } = await db
    .from("bling_compradores")
    .select("id, nome, ignorado_motivo, ignorado_para_sempre")
    .eq("organization_id", orgId)
    .eq("ignorado", true)
    .order("ignorado_em", { ascending: false })
    .limit(100);
  const { data: execucoes } = await db
    .from("bling_execucoes")
    .select("fase, iniciado_em, chamadas, efeito, erro, contagens")
    .eq("organization_id", orgId)
    .order("iniciado_em", { ascending: false })
    .limit(10);
  const { data: envios } = await db
    .from("bling_envios_ao_funil")
    .select("id, estado, quantidade, criados, cursor, selecionados, pulados, created_at")
    .eq("organization_id", orgId)
    .order("created_at", { ascending: false })
    .limit(5);
  const { data: org } = await db.from("organizations").select("settings").eq("id", orgId).maybeSingle();
  const crm = ((org as { settings?: { crm?: Record<string, unknown> } } | null)?.settings?.crm ?? {}) as Record<string, unknown>;
  const listas = [crm.internal_contact_tags, crm.team_contact_tags].flatMap((l) => (Array.isArray(l) ? l : []));

  return {
    conexao: {
      estado: c?.estado ?? "sem_credenciais",
      tem_credenciais: !!(c?.client_id_cifrado && c?.client_secret_cifrado),
      empresa_id: c?.bling_empresa_id ?? null,
      empresa_nome: x.bling_empresa_nome ?? null,
      conectado_em: x.conectado_em ?? null,
      motivo: x.motivo ?? null,
    },
    estado: e
      ? {
          fase: e.fase,
          importado_em: e.importado_em,
          ensaio: e.ensaio,
          ensaio_desde: e.ensaio_desde,
          mapa_lojas: mapa,
          lojas: [...idsDeLoja].sort().map((id) => ({
            id,
            nome: cache.canais?.[id]?.descricao ?? null,
            tipo: cache.canais?.[id]?.tipo ?? null,
            canal: mapa[id] ?? "pendente",
          })),
          // O valor EFETIVO de cada situação (marcação na tela, senão a regra
          // padrão: Atendido e Verificado contam, Em devolução não). Só as
          // explícitas deixavam a tela toda desmarcada enquanto a contagem
          // seguia a regra padrão.
          situacoes_marcadas: Object.fromEntries(
            (cache.situacoes ?? []).map((s) => [String(s.id), situacaoConta(s.id, configDaClassificacao(e, ""))]),
          ),
          situacoes: (cache.situacoes ?? []).map((s) => ({ id: s.id, nome: s.nome ?? null })),
          familias: (e.familias ?? {}) as Record<string, string>,
          categorias: Object.entries(cache.categorias ?? {}).map(([id, nome]) => ({ id, nome })),
          faixas: { ticket_baixo: Number(e.faixas?.ticket_baixo ?? 150), ticket_alto: Number(e.faixas?.ticket_alto ?? 400) },
          teto_diario: Number(e.teto_diario),
          uso_dia: e.uso_dia,
          uso_chamadas: Number(e.uso_chamadas ?? 0),
          bloqueado_dia_desde: e.bloqueado_dia_desde,
          falhas_seguidas: Number(e.falhas_seguidas ?? 0),
          ultimo_erro: e.ultimo_erro,
          ultimo_erro_em: e.ultimo_erro_em,
          ultima_execucao_em: e.ultima_execucao_em,
          ultimo_incremental_em: e.ultimo_incremental_em,
        }
      : null,
    compradores: {
      total: await contar(db.from("bling_compradores").select("id", { count: "exact", head: true }).eq("organization_id", orgId)),
      com_ficha: await contar(
        db.from("bling_compradores").select("id", { count: "exact", head: true }).eq("organization_id", orgId).not("contact_id", "is", null),
      ),
      ignorados: ((ignorados ?? []) as { id: string; nome: string | null; ignorado_motivo: string | null; ignorado_para_sempre: boolean }[]).map((i) => ({
        id: i.id,
        nome: i.nome,
        motivo: i.ignorado_motivo,
        para_sempre: i.ignorado_para_sempre,
      })),
    },
    execucoes: (execucoes ?? []) as RetratoDoBling["execucoes"],
    envios: ((envios ?? []) as Array<RetratoDoBling["envios"][number] & { selecionados: string[] }>).map(({ selecionados, ...r }) => ({
      ...r,
      total: Array.isArray(selecionados) ? selecionados.length : 0,
    })),
    regras_ativas: await regrasAtivas(db, orgId, e?.pipeline_id ?? null),
    marcacoes_que_desligam_a_ia: [...new Set(listas.filter((t): t is string => typeof t === "string" && (t === "mkt" || t.startsWith("mkt:"))))],
  };
}

// ── Configuração (PATCH) ────────────────────────────────────────────────────

const canalSchema = z.enum([...MARKETPLACES, "loja_propria", "ignorar", "pendente"]);

export const configSchema = z
  .object({
    mapa_lojas: z.record(z.string().regex(/^\d{1,20}$/), canalSchema).optional(),
    situacoes_marcadas: z.record(z.string().regex(/^\d{1,20}$/), z.boolean()).optional(),
    familias: z.record(z.string().regex(/^\d{1,20}$/), z.string().trim().min(1).max(60)).optional(),
    faixas: z
      .object({ ticket_baixo: z.number().min(0).max(1_000_000), ticket_alto: z.number().min(0).max(1_000_000) })
      .refine((f) => f.ticket_baixo < f.ticket_alto, { message: "ticket_baixo precisa ser menor que ticket_alto" })
      .optional(),
    teto_diario: z.number().int().min(100).max(120_000).optional(),
  })
  .strict()
  .refine((o) => Object.keys(o).length > 0, { message: "nada a alterar" });

export type ConfigDoBling = z.infer<typeof configSchema>;

/**
 * Grava a configuração. Mapas, situações, famílias e faixas mudam a
 * classificação: nova geração (a execução em curso para) e recálculo de tudo.
 * O teto diário sozinho não muda a classificação.
 */
export async function gravarConfig(db: SupabaseClient, orgId: string, cfg: ConfigDoBling): Promise<{ recalcula: boolean }> {
  const e = await lerEstado(db, orgId);
  if (!e) throw new Error("sem_estado");
  const mudaClassificacao = cfg.mapa_lojas !== undefined || cfg.situacoes_marcadas !== undefined || cfg.familias !== undefined || cfg.faixas !== undefined;
  const patch: Record<string, unknown> = {};
  if (cfg.mapa_lojas) patch.mapa_lojas = { ...(e.mapa_lojas ?? {}), ...cfg.mapa_lojas };
  if (cfg.situacoes_marcadas) patch.situacoes_marcadas = { ...(e.situacoes_marcadas ?? {}), ...cfg.situacoes_marcadas };
  if (cfg.familias) patch.familias = { ...(e.familias ?? {}), ...cfg.familias };
  if (cfg.faixas) patch.faixas = cfg.faixas;
  if (cfg.teto_diario !== undefined) patch.teto_diario = cfg.teto_diario;
  if (mudaClassificacao) {
    await novaGeracao(db, orgId, { ...patch, recalcular_tudo: true });
  } else {
    const { error } = await db.from("bling_estado").update({ ...patch, updated_at: new Date().toISOString() }).eq("organization_id", orgId);
    if (error) throw new Error(`bling_estado: ${error.message}`);
  }
  return { recalcula: mudaClassificacao };
}

// ── Ações ───────────────────────────────────────────────────────────────────

/** "Importar": só a partir do ensaio pronto. Devolve se a fase mudou. */
export async function confirmarImportacao(db: SupabaseClient, orgId: string, userId: string): Promise<boolean> {
  const agora = new Date().toISOString();
  const { data, error } = await db
    .from("bling_estado")
    .update({ fase: "materializando", importado_em: agora, importado_por: userId, updated_at: agora })
    .eq("organization_id", orgId)
    .eq("fase", "aguardando_importar")
    .select("organization_id");
  if (error) throw new Error(`bling_estado: ${error.message}`);
  return (data ?? []).length > 0;
}

/**
 * "Liberar" um comprador ignorado: volta a ser lido e materializado (a ficha e
 * os pedidos são refeitos na próxima execução). Quem foi anonimizado é
 * ignorado PARA SEMPRE e não se libera.
 */
export async function liberarComprador(db: SupabaseClient, orgId: string, compradorId: string): Promise<"liberado" | "para_sempre" | "nao_encontrado"> {
  const { data } = await db
    .from("bling_compradores")
    .select("id, ignorado, ignorado_para_sempre")
    .eq("organization_id", orgId)
    .eq("id", compradorId)
    .maybeSingle();
  const c = data as { id: string; ignorado: boolean; ignorado_para_sempre: boolean } | null;
  if (!c || !c.ignorado) return "nao_encontrado";
  if (c.ignorado_para_sempre) return "para_sempre";
  const { error } = await db
    .from("bling_compradores")
    .update({ ignorado: false, ignorado_motivo: null, ignorado_em: null, materializado_em: null, contact_id: null, updated_at: new Date().toISOString() })
    .eq("organization_id", orgId)
    .eq("id", compradorId)
    .eq("ignorado_para_sempre", false);
  if (error) throw new Error(`bling_compradores: ${error.message}`);
  return "liberado";
}
