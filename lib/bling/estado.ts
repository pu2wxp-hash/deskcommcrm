/**
 * O estado da integração com o Bling por organização (`bling_estado`, MP1 D8):
 * a fase, o aluguel da execução, a `geracao` e o uso do dia.
 *
 * Regras que moram aqui:
 *   - uma fase por chamada do cron, com aluguel `executando_ate` = prazo + 30 s,
 *     tomado por `UPDATE … WHERE executando_ate IS NULL OR executando_ate < now()`;
 *   - toda ação da tela incrementa `geracao`. Antes de gravar cursor ou limpar
 *     marca, a fase confere que a geração não mudou — `gravarCursor` faz isso
 *     NA MESMA instrução (`.eq("geracao", …)`), e se nada voltou a fase descarta o
 *     próprio trabalho (`GeracaoMudou`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { CanalDaLoja, ConfigDaClassificacao, SituacaoDaConta } from "./classificar";
import type { ClienteDoBling } from "./cliente";
import { FOLGA_DO_ALUGUEL_S, FUSO, TETO_DIARIO_PADRAO } from "./constantes";

export type FaseDoBling =
  | "lendo"
  | "detalhando_contatos"
  | "aguardando_importar"
  | "materializando"
  | "completando"
  | "em_dia";

export interface EstadoDoBling {
  organization_id: string;
  pipeline_id: string | null;
  fase: FaseDoBling | null;
  geracao: number;
  executando_ate: string | null;
  mapa_lojas: Record<string, CanalDaLoja>;
  situacoes_marcadas: Record<string, boolean>;
  familias: Record<string, string>;
  faixas: { ticket_baixo?: number; ticket_alto?: number };
  teto_diario: number;
  cursores: Record<string, unknown>;
  cache: CacheDoBling;
  ensaio: Record<string, unknown> | null;
  ensaio_desde: string | null;
  importado_em: string | null;
  uso_dia: string | null;
  uso_chamadas: number;
  bloqueado_dia_desde: string | null;
  proximo_teste_em: string | null;
  dias_no_teto: number;
  falhas_seguidas: number;
  ultimo_erro: string | null;
  ultimo_erro_em: string | null;
  ultima_execucao_em: string | null;
  recalcular_tudo: boolean;
  ultimo_recalculo_dia: string | null;
  ultimo_incremental_em: string | null;
  ultimos_sumidos_em: string | null;
}

export interface CacheDoBling {
  /** `loja.id` → canal de venda. */
  canais?: Record<string, { descricao: string | null; tipo: string | null; situacao: number | null }>;
  /** `tipo` → `agrupador` (`/canais-venda/tipos`; 3 = Marketplace). */
  tipos?: Record<string, number | null>;
  situacoes?: SituacaoDaConta[];
  consumidor_final?: number | null;
  /** id do produto → id da categoria (0 = sem categoria). */
  produtos?: Record<string, number>;
  /** id da categoria → descrição. */
  categorias?: Record<string, string>;
  /** Corte do VIP do último recálculo completo (D7). */
  vip?: { ativo: boolean; corte: number };
}

/** A organização desistiu de esperar: a geração mudou durante a fase. */
export class GeracaoMudou extends Error {
  constructor() {
    super("geracao_mudou");
    this.name = "GeracaoMudou";
  }
}

const COLUNAS = "*";

export async function lerEstado(db: SupabaseClient, orgId: string): Promise<EstadoDoBling | null> {
  const { data, error } = await db.from("bling_estado").select(COLUNAS).eq("organization_id", orgId).maybeSingle();
  if (error) throw new Error(`bling_estado: ${error.message}`);
  return (data as EstadoDoBling | null) ?? null;
}

/** Garante a linha de estado (nasce em `lendo`). */
export async function garantirEstado(db: SupabaseClient, orgId: string): Promise<void> {
  const { error } = await db
    .from("bling_estado")
    .upsert({ organization_id: orgId, fase: "lendo" }, { onConflict: "organization_id", ignoreDuplicates: true });
  if (error) throw new Error(`bling_estado: ${error.message}`);
}

/** Toma o aluguel da execução. `null` = outra execução está rodando. */
export async function tomarAluguel(db: SupabaseClient, orgId: string, prazo: Date, agora: Date): Promise<EstadoDoBling | null> {
  const ate = new Date(prazo.getTime() + FOLGA_DO_ALUGUEL_S * 1000).toISOString();
  const { data, error } = await db
    .from("bling_estado")
    .update({ executando_ate: ate })
    .eq("organization_id", orgId)
    .or(`executando_ate.is.null,executando_ate.lt.${agora.toISOString()}`)
    .select(COLUNAS);
  if (error) throw new Error(`bling_estado aluguel: ${error.message}`);
  const linha = (data as EstadoDoBling[] | null)?.[0];
  return linha ?? null;
}

export async function soltarAluguel(db: SupabaseClient, orgId: string, extra: Record<string, unknown>): Promise<void> {
  await db
    .from("bling_estado")
    .update({ ...extra, executando_ate: null, updated_at: new Date().toISOString() })
    .eq("organization_id", orgId);
}

/** A data de hoje em America/Sao_Paulo (AAAA-MM-DD). */
export function hojeEmSaoPaulo(agora: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit" }).format(agora);
}

/** A hora (0–23) em America/Sao_Paulo. */
export function horaEmSaoPaulo(agora: Date): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: FUSO, hour: "2-digit", hourCycle: "h23" }).format(agora));
}

/** `AAAA-MM-DD HH:MM:SS` no horário de Brasília, o formato dos filtros de alteração. */
export function dataHoraDoBling(instante: Date): string {
  const p = new Intl.DateTimeFormat("en-CA", {
    timeZone: FUSO,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instante);
  const v = (t: string) => p.find((x) => x.type === t)?.value ?? "00";
  return `${v("year")}-${v("month")}-${v("day")} ${v("hour")}:${v("minute")}:${v("second")}`;
}

/** A configuração atual da classificação, a partir do estado. */
export function configDaClassificacao(e: EstadoDoBling, hoje: string): ConfigDaClassificacao {
  const marcadas: Record<string, boolean> = {};
  for (const [id, sim] of Object.entries(e.situacoes_marcadas ?? {})) if (typeof sim === "boolean") marcadas[id] = sim;
  const nomesDasLojas: Record<string, string> = {};
  for (const [id, c] of Object.entries(e.cache?.canais ?? {})) if (c.descricao) nomesDasLojas[id] = c.descricao;
  return {
    situacoes: e.cache?.situacoes ?? [],
    marcadas,
    mapaLojas: e.mapa_lojas ?? {},
    nomesDasLojas,
    faixas: { ticketBaixo: Number(e.faixas?.ticket_baixo ?? 150), ticketAlto: Number(e.faixas?.ticket_alto ?? 400) },
    hoje,
  };
}

/** O que toda fase recebe. */
export interface ContextoDaFase {
  db: SupabaseClient;
  cli: ClienteDoBling;
  orgId: string;
  empresaId: string;
  estado: EstadoDoBling;
  agora: Date;
  hoje: string;
  /** Contagens da execução (vão para `bling_execucoes`, sem dado pessoal). */
  contagens: Record<string, number>;
  /** Houve escrita fora de `bling_*` (vai para a auditoria). */
  efeito: boolean;
  /** Avisos a abrir na Central ao fim da execução. */
  avisos: AvisoDoBling[];
}

export interface AvisoDoBling {
  tipo:
    | "falhas"
    | "reconectar"
    | "teto_diario"
    | "sumidos"
    | "loja_pendente"
    | "ensaio_parado";
  n?: number;
}

export function somar(ctx: Pick<ContextoDaFase, "contagens">, chave: string, n = 1): void {
  ctx.contagens[chave] = (ctx.contagens[chave] ?? 0) + n;
}

/**
 * Grava um cursor (ou outra coluna do estado) SÓ se a geração não mudou. Se
 * mudou, lança `GeracaoMudou` e a fase descarta o próprio trabalho.
 */
export async function gravarComGeracao(ctx: Pick<ContextoDaFase, "db" | "orgId" | "estado">, campos: Record<string, unknown>): Promise<void> {
  const { data, error } = await ctx.db
    .from("bling_estado")
    .update({ ...campos, updated_at: new Date().toISOString() })
    .eq("organization_id", ctx.orgId)
    .eq("geracao", ctx.estado.geracao)
    .select("organization_id");
  if (error) throw new Error(`bling_estado: ${error.message}`);
  if (!data || (data as unknown[]).length === 0) throw new GeracaoMudou();
  Object.assign(ctx.estado, campos);
}

export async function gravarCursor(ctx: Pick<ContextoDaFase, "db" | "orgId" | "estado">, chave: string, valor: unknown): Promise<void> {
  const cursores = { ...(ctx.estado.cursores ?? {}), [chave]: valor };
  await gravarComGeracao(ctx, { cursores });
}

export function cursor<T>(ctx: Pick<ContextoDaFase, "estado">, chave: string): T | undefined {
  return (ctx.estado.cursores ?? {})[chave] as T | undefined;
}

/** Ação da tela: incrementa a geração (as fases em curso descartam o trabalho). */
export async function novaGeracao(db: SupabaseClient, orgId: string, extra: Record<string, unknown> = {}): Promise<void> {
  const e = await lerEstado(db, orgId);
  const geracao = Number(e?.geracao ?? 0) + 1;
  const { error } = await db
    .from("bling_estado")
    .update({ ...extra, geracao, updated_at: new Date().toISOString() })
    .eq("organization_id", orgId);
  if (error) throw new Error(`bling_estado: ${error.message}`);
}

export const TETO_PADRAO = TETO_DIARIO_PADRAO;
