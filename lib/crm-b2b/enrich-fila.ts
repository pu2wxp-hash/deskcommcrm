/**
 * A fila da Receita (MP1, D11.1).
 *
 * A criação e a importação de empresa só marcam `pending`; esta fila consulta a
 * BrasilAPI pelo cron `/api/v1/cron/enriquecimento-empresas`:
 *
 *   - entra a empresa `pending` **com** `normalized_cnpj`, cuja
 *     `enrichment_retry_at` já passou (ou é nula), de organização com o módulo de
 *     empresas (`crm_b2b`) ligado e operante — com ou sem o interruptor do
 *     enriquecimento, que controla só o Maps e o site;
 *   - a empresa criada por uma pessoa (`created_by` preenchido) passa à frente;
 *     dentro de cada grupo, a mais antiga primeiro;
 *   - 1 consulta por segundo; o `Retry-After` da BrasilAPI suspende a fila até o
 *     prazo dado (a fila é da INSTALAÇÃO: a BrasilAPI limita pela origem);
 *   - `processing` há mais de 10 minutos volta a `pending`;
 *   - 5 recusas seguidas (429/403) pausam a fila por 1 hora e avisam na Central
 *     as organizações que têm empresa esperando.
 *
 * O "Enriquecer" manual e o lookup da tela continuam síncronos e não passam por aqui.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { BrasilApiClient } from "@/lib/brasil-api/client";
import type { ResultadoDoEnriquecimento } from "@/lib/crm-b2b/enrich";
import { enrichCompanyFromBrasilApi } from "@/lib/crm-b2b/enrich";
import { avisarEnriquecimento, resolverAvisosDeEnriquecimento } from "@/lib/crm-b2b/enriquecimento-avisos";
import { empresasComModuloDesligado, moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { idsDeOrgsParadas } from "@/lib/organizacao/operante";

type SB = SupabaseClient;

export const INTERVALO_DA_RECEITA_MS = 1000;
export const PROCESSANDO_PRESO_MS = 10 * 60 * 1000;
export const RECUSAS_PARA_PAUSAR = 5;
export const PAUSA_DA_RECEITA_MS = 60 * 60 * 1000;

/**
 * As organizações FORA do enriquecimento nesta rodada: as que desligaram o
 * módulo de empresas e as paradas. `null` = o módulo está desligado na
 * instalação, ou a leitura falhou (falha fechada: ninguém é processado).
 */
export async function orgsForaDoModuloDeEmpresas(db: SB): Promise<Set<string> | null> {
  if (!(await moduloLigado(db, "crm_b2b"))) return null;
  const desligadas = await empresasComModuloDesligado(db, "crm_b2b");
  if (desligadas === null) return null;
  let paradas: string[];
  try {
    paradas = await idsDeOrgsParadas(db);
  } catch (e) {
    logger.warn("enriquecimento: organizações paradas ilegíveis — ninguém será processado", {
      error: e instanceof Error ? e.message : String(e),
    });
    return null;
  }
  return new Set([...desligadas, ...paradas]);
}

export interface DepsDaFila {
  cliente?: BrasilApiClient;
  agora?: () => Date;
  dormir?: (ms: number) => Promise<void>;
  /** Até quando esta rodada pode consultar (epoch ms). */
  prazo: number;
}

export interface ResultadoDaFila {
  consultadas: number;
  recuperadas: number;
  pausada: boolean;
  /** Por organização: quantas foram concluídas, reagendadas e recusadas de vez. */
  porOrg: Map<string, { concluidas: number; reagendadas: number; falhas: number }>;
}

interface EstadoDaInstalacao {
  receita_proxima_em: string | null;
  receita_recusas_seguidas: number;
  receita_pausada_ate: string | null;
}

async function lerInstalacao(db: SB): Promise<EstadoDaInstalacao> {
  const { data } = await db
    .from("enriquecimento_instalacao")
    .select("receita_proxima_em, receita_recusas_seguidas, receita_pausada_ate")
    .eq("id", 1)
    .maybeSingle();
  return (data as EstadoDaInstalacao | null) ?? { receita_proxima_em: null, receita_recusas_seguidas: 0, receita_pausada_ate: null };
}

async function gravarInstalacao(db: SB, mudanca: Partial<EstadoDaInstalacao>): Promise<void> {
  const { error } = await db
    .from("enriquecimento_instalacao")
    .upsert({ id: 1, ...mudanca, updated_at: new Date().toISOString() }, { onConflict: "id" });
  if (error) logger.warn("enriquecimento: estado da fila da Receita não gravado", { codigo: error.code });
}

/** `processing` há mais de 10 minutos volta a `pending` (o cron caiu no meio). */
export async function recuperarPresas(db: SB, agora: Date): Promise<number> {
  const limite = new Date(agora.getTime() - PROCESSANDO_PRESO_MS).toISOString();
  const { data, error } = await db
    .from("companies")
    .update({ enrichment_status: "pending" })
    .eq("enrichment_status", "processing")
    .lt("updated_at", limite)
    .select("id");
  if (error) {
    logger.warn("enriquecimento: recuperação de processing falhou", { codigo: error.code });
    return 0;
  }
  return (data ?? []).length;
}

/** O pedaço do construtor do PostgREST que a fila usa (o tipo inteiro estoura a profundidade do tsc). */
interface ConsultaDaFila {
  not(coluna: string, operador: string, valor: unknown): ConsultaDaFila;
  is(coluna: string, valor: null): ConsultaDaFila;
  order(coluna: string, opcoes: { ascending: boolean }): ConsultaDaFila;
  limit(n: number): PromiseLike<{ data: unknown; error: { code?: string } | null }>;
}

function filtroDeOrgs(fora: Set<string>): string | null {
  return fora.size > 0 ? `(${[...fora].join(",")})` : null;
}

/** A próxima empresa da fila: primeiro as criadas por gente, depois as demais; a mais antiga primeiro. */
export async function proximaDaFila(db: SB, fora: Set<string>, agora: Date): Promise<{ id: string; organization_id: string } | null> {
  const iso = agora.toISOString();
  const orgs = filtroDeOrgs(fora);
  for (const daPessoa of [true, false]) {
    let q = db
      .from("companies")
      .select("id, organization_id")
      .eq("enrichment_status", "pending")
      .not("normalized_cnpj", "is", null)
      .or(`enrichment_retry_at.is.null,enrichment_retry_at.lte.${iso}`) as unknown as ConsultaDaFila;
    q = daPessoa ? q.not("created_by", "is", null) : q.is("created_by", null);
    if (orgs) q = q.not("organization_id", "in", orgs);
    const { data, error } = await q.order("created_at", { ascending: true }).limit(1);
    if (error) {
      logger.warn("enriquecimento: leitura da fila da Receita falhou", { codigo: error.code });
      return null;
    }
    const linha = ((data ?? []) as { id: string; organization_id: string }[])[0];
    if (linha) return linha;
  }
  return null;
}

/** Toma a empresa para esta rodada; `false` = outra rodada tomou antes. */
async function tomar(db: SB, alvo: { id: string; organization_id: string }): Promise<boolean> {
  const { data } = await db
    .from("companies")
    .update({ enrichment_status: "processing" })
    .eq("organization_id", alvo.organization_id)
    .eq("id", alvo.id)
    .eq("enrichment_status", "pending")
    .select("id");
  return (data ?? []).length > 0;
}

async function orgsEsperando(db: SB, fora: Set<string>): Promise<string[]> {
  let q = db
    .from("companies")
    .select("organization_id")
    .eq("enrichment_status", "pending")
    .not("normalized_cnpj", "is", null) as unknown as ConsultaDaFila;
  const orgs = filtroDeOrgs(fora);
  if (orgs) q = q.not("organization_id", "in", orgs);
  const { data } = await q.limit(1000);
  return [...new Set(((data ?? []) as { organization_id: string }[]).map((l) => l.organization_id))];
}

function somar(r: ResultadoDaFila, org: string, campo: "concluidas" | "reagendadas" | "falhas"): void {
  const atual = r.porOrg.get(org) ?? { concluidas: 0, reagendadas: 0, falhas: 0 };
  atual[campo] += 1;
  r.porOrg.set(org, atual);
}

const dormirDeVerdade = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

export async function rodarFilaDaReceita(db: SB, fora: Set<string>, deps: DepsDaFila): Promise<ResultadoDaFila> {
  const agora = deps.agora ?? (() => new Date());
  const dormir = deps.dormir ?? dormirDeVerdade;
  const resultado: ResultadoDaFila = { consultadas: 0, recuperadas: 0, pausada: false, porOrg: new Map() };

  resultado.recuperadas = await recuperarPresas(db, agora());

  const inst = await lerInstalacao(db);
  const agoraMs = agora().getTime();
  if (inst.receita_pausada_ate && Date.parse(inst.receita_pausada_ate) > agoraMs) {
    resultado.pausada = true;
    return resultado;
  }
  if (inst.receita_proxima_em && Date.parse(inst.receita_proxima_em) > agoraMs) return resultado;

  let recusas = inst.receita_recusas_seguidas ?? 0;
  const recusasNoInicio = recusas;
  let ultima = 0;
  const avisosResolvidos = new Set<string>();

  while (agora().getTime() + INTERVALO_DA_RECEITA_MS < deps.prazo) {
    const alvo = await proximaDaFila(db, fora, agora());
    if (!alvo) break;
    if (!(await tomar(db, alvo))) continue;

    const espera = ultima + INTERVALO_DA_RECEITA_MS - agora().getTime();
    if (espera > 0) await dormir(espera);
    ultima = agora().getTime();

    const r: ResultadoDoEnriquecimento = await enrichCompanyFromBrasilApi(db, {
      organizationId: alvo.organization_id,
      companyId: alvo.id,
      ...(deps.cliente ? { cliente: deps.cliente } : {}),
      agora,
    });
    resultado.consultadas += 1;

    if (r.status === "completed") {
      recusas = 0;
      somar(resultado, alvo.organization_id, "concluidas");
      if (!avisosResolvidos.has(alvo.organization_id)) {
        avisosResolvidos.add(alvo.organization_id);
        await resolverAvisosDeEnriquecimento(db, alvo.organization_id, ["receita_parada"]);
      }
      continue;
    }
    if (r.status === "pending") {
      somar(resultado, alvo.organization_id, "reagendadas");
      recusas = r.recusa ? recusas + 1 : 0;
      if (recusas >= RECUSAS_PARA_PAUSAR) {
        const ate = new Date(agora().getTime() + PAUSA_DA_RECEITA_MS);
        await gravarInstalacao(db, { receita_pausada_ate: ate.toISOString(), receita_recusas_seguidas: 0 });
        resultado.pausada = true;
        logger.warn("enriquecimento: fila da Receita pausada por 1 hora", { recusas });
        const ateTexto = ate.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });
        for (const org of await orgsEsperando(db, fora)) {
          await avisarEnriquecimento(db, org, { tipo: "receita_parada", ate: ateTexto });
        }
        return resultado;
      }
      if (r.retryAfterSec !== undefined && r.retryAfterSec > 0) {
        await gravarInstalacao(db, {
          receita_proxima_em: new Date(agora().getTime() + r.retryAfterSec * 1000).toISOString(),
          receita_recusas_seguidas: recusas,
        });
        return resultado;
      }
      continue;
    }
    recusas = 0;
    somar(resultado, alvo.organization_id, "falhas");
  }

  if (recusas !== recusasNoInicio) await gravarInstalacao(db, { receita_recusas_seguidas: recusas });
  return resultado;
}
