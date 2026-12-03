/**
 * Uma rodada do cron do Bling (MP1, D12): rodízio entre as organizações com
 * conexão (ou fila do "Levar ao funil"), dentro de 45 segundos.
 *
 *   - Organizações paradas (`idsDeOrgsParadas`) ficam fora.
 *   - O orçamento é dividido igualmente: cada organização recebe o que sobra
 *     dividido pelas que faltam, então o tempo que uma não usa passa à seguinte.
 *   - O ponto de partida gira a cada minuto, para nenhuma organização ficar
 *     sempre por último.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { moduloLigado } from "@/lib/instalacao/modulos";
import { idsDeOrgsParadas } from "@/lib/organizacao/operante";

import { ORCAMENTO_DO_CRON_MS } from "./constantes";
import { type DepsDoMotor, executarOrganizacao, type ResultadoDaExecucao } from "./motor";

export async function organizacoesDaRodada(db: SupabaseClient): Promise<string[]> {
  const { data: conexoes, error } = await db.from("bling_conexoes").select("organization_id").in("estado", ["conectada", "precisa_reconectar"]);
  if (error) throw new Error(`bling_conexoes: ${error.message}`);
  const { data: fila, error: e2 } = await db.from("bling_envios_ao_funil").select("organization_id").eq("estado", "na_fila");
  if (e2) throw new Error(`bling_envios_ao_funil: ${e2.message}`);
  const paradas = new Set(await idsDeOrgsParadas(db));
  const ids = new Set<string>();
  for (const l of [...(conexoes ?? []), ...(fila ?? [])] as { organization_id: string }[]) {
    if (!paradas.has(l.organization_id)) ids.add(l.organization_id);
  }
  return [...ids].sort();
}

export async function rodarBling(
  db: SupabaseClient,
  agora: Date,
  deps: Partial<DepsDoMotor> = {},
): Promise<ResultadoDaExecucao[]> {
  const orgs = await organizacoesDaRodada(db);
  if (orgs.length === 0) return [];
  const relogio = deps.agora ?? (() => new Date());
  const fim = agora.getTime() + ORCAMENTO_DO_CRON_MS;
  const giro = Math.floor(agora.getTime() / 60_000) % orgs.length;
  const ordem = [...orgs.slice(giro), ...orgs.slice(0, giro)];
  const motor: DepsDoMotor = {
    ...deps,
    db,
    materializacao: deps.materializacao ?? { empresasLigadas: (orgId) => moduloLigado(db, "crm_b2b", orgId) },
  };
  const resultados: ResultadoDaExecucao[] = [];
  for (let i = 0; i < ordem.length; i++) {
    const resta = fim - relogio().getTime();
    if (resta <= 0) break;
    const prazo = new Date(relogio().getTime() + Math.floor(resta / (ordem.length - i)));
    resultados.push(await executarOrganizacao(motor, ordem[i]!, prazo));
  }
  return resultados;
}
