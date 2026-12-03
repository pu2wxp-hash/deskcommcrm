/**
 * Uma rodada do enriquecimento das empresas (MP1, D11 e D12) — o que o cron
 * `/api/v1/cron/enriquecimento-empresas` executa a cada minuto.
 *
 *   1. **A fila da Receita** (BrasilAPI), para TODA organização com o módulo de
 *      empresas (`crm_b2b`) ligado e operante — com ou sem o interruptor. Ela fica
 *      com no máximo `ORCAMENTO_DA_RECEITA_MS` do orçamento, para não deixar o
 *      Maps e o site sem vez quando há milhares de CNPJs na fila.
 *   2. **Maps e site**, SÓ para as organizações com o interruptor ligado
 *      (`enriquecimento_config.ligado`), em rodízio: o tempo que sobra é dividido
 *      igualmente entre elas, Maps primeiro (pode trazer o site), site depois.
 *
 * Organização parada, sem o módulo, ou com a leitura dos módulos falhando: fora
 * (falha fechada — `orgsForaDoModuloDeEmpresas`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { BrasilApiClient } from "@/lib/brasil-api/client";
import type { ResultadoDaFila } from "@/lib/crm-b2b/enrich-fila";
import { orgsForaDoModuloDeEmpresas, rodarFilaDaReceita } from "@/lib/crm-b2b/enrich-fila";
import type { ClienteDoPlaces, ConfigDoEnriquecimento, ResultadoDoMaps } from "@/lib/crm-b2b/enrich-maps";
import { rodarMapsDaOrganizacao } from "@/lib/crm-b2b/enrich-maps";
import type { LeitorDeSite, ResultadoDoSite } from "@/lib/crm-b2b/enrich-site-contatos";
import { rodarSiteDaOrganizacao } from "@/lib/crm-b2b/enrich-site-contatos";
import { logger } from "@/lib/logger";

type SB = SupabaseClient;

/** O orçamento da rodada inteira (o cron tem 60 s de `maxDuration`). */
export const ORCAMENTO_DA_RODADA_MS = 45_000;
/** A parte máxima da Receita; o que ela não usar fica para o Maps e o site. */
export const ORCAMENTO_DA_RECEITA_MS = 20_000;

export interface ResultadoDaOrganizacao {
  orgId: string;
  maps: ResultadoDoMaps[];
  site: ResultadoDoSite[];
}

export interface ResultadoDaRodada {
  /** `null` = ninguém foi processado (módulo desligado ou leitura falhou). */
  receita: ResultadoDaFila | null;
  organizacoes: ResultadoDaOrganizacao[];
}

export interface DepsDaRodada {
  cliente?: BrasilApiClient;
  places?: ClienteDoPlaces;
  leitor?: LeitorDeSite;
  chave?: (db: SB, org: string) => Promise<string | null>;
  dormir?: (ms: number) => Promise<void>;
  agora?: () => Date;
}

async function organizacoesLigadas(db: SB, fora: Set<string>): Promise<ConfigDoEnriquecimento[]> {
  const { data, error } = await db
    .from("enriquecimento_config")
    .select("organization_id, ligado, teto_text_search, teto_details, maps_ultimo_erro")
    .eq("ligado", true)
    .order("organization_id", { ascending: true });
  if (error) {
    logger.warn("enriquecimento: leitura do interruptor falhou — Maps e site ficam para a próxima rodada", { codigo: error.code });
    return [];
  }
  return ((data ?? []) as ConfigDoEnriquecimento[]).filter((c) => c.ligado === true && !fora.has(c.organization_id));
}

export async function rodarEnriquecimento(db: SB, inicio: Date, deps: DepsDaRodada = {}): Promise<ResultadoDaRodada> {
  const agora = deps.agora ?? (() => new Date());
  const fim = inicio.getTime() + ORCAMENTO_DA_RODADA_MS;
  const fora = await orgsForaDoModuloDeEmpresas(db);
  if (fora === null) return { receita: null, organizacoes: [] };

  const receita = await rodarFilaDaReceita(db, fora, {
    prazo: Math.min(fim, inicio.getTime() + ORCAMENTO_DA_RECEITA_MS),
    agora,
    ...(deps.cliente ? { cliente: deps.cliente } : {}),
    ...(deps.dormir ? { dormir: deps.dormir } : {}),
  });

  const organizacoes: ResultadoDaOrganizacao[] = [];
  const ligadas = await organizacoesLigadas(db, fora);
  for (let i = 0; i < ligadas.length; i++) {
    const restante = fim - agora().getTime();
    if (restante <= 0) break;
    const cfg = ligadas[i]!;
    const prazo = agora().getTime() + Math.floor(restante / (ligadas.length - i));
    const maps = await rodarMapsDaOrganizacao(db, cfg, {
      prazo,
      agora,
      ...(deps.places ? { places: deps.places } : {}),
      ...(deps.chave ? { chave: deps.chave } : {}),
    });
    const site = await rodarSiteDaOrganizacao(db, cfg.organization_id, {
      prazo,
      agora,
      ...(deps.leitor ? { leitor: deps.leitor } : {}),
    });
    organizacoes.push({ orgId: cfg.organization_id, maps, site });
  }
  return { receita, organizacoes };
}
