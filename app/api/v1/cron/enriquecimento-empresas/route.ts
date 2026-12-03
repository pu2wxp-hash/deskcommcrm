/**
 * GET/POST /api/v1/cron/enriquecimento-empresas — o enriquecimento das empresas
 * (MP1, D11 e D12).
 *
 * Uma rodada por minuto (`docker/scheduler/entrypoint.sh`), 45 s de orçamento
 * (`lib/crm-b2b/enriquecimento-rodada.ts`): a fila da Receita para toda
 * organização com o módulo de empresas ligado e operante; o Maps e o site só
 * para as que ligaram o interruptor, em rodízio. Organizações paradas ficam fora.
 *
 * Auditoria só quando houve efeito, uma linha por organização e por etapa:
 * `companies.enriched` (a Receita concluiu empresas), `companies.enriched_maps`
 * (o Maps gravou) e `companies.enriched_site_email` (o site trouxe contato).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import type { ResultadoDaRodada } from "@/lib/crm-b2b/enriquecimento-rodada";
import { rodarEnriquecimento } from "@/lib/crm-b2b/enriquecimento-rodada";
import { recursoOcioso } from "@/lib/cron/piso-ocioso";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
// O orçamento é 45 s; a plataforma não pode cortar antes.
export const maxDuration = 60;

/**
 * Os passos que rodam DEPOIS do portão do piso ocioso, na ordem do arquivo.
 * `tests/unit/cron-passa-pelo-portao.test.ts` lê o AST e reprova se divergir.
 */
const PASSOS_DEPOIS_DO_PORTAO = [
  "const admin",
  "let rodada",
  "try",
  "const efeitos",
  "if (efeitos.length > 0)",
  "return",
] as const;
void PASSOS_DEPOIS_DO_PORTAO;

type Efeito = { action: "companies.enriched" | "companies.enriched_maps" | "companies.enriched_site_email"; orgId: string; metadata: Record<string, unknown> };

/** O que a rodada mudou, por organização e etapa — só o que tem efeito vira auditoria. */
function efeitosDaRodada(rodada: ResultadoDaRodada): Efeito[] {
  const efeitos: Efeito[] = [];
  for (const [orgId, c] of rodada.receita?.porOrg ?? []) {
    if (c.concluidas > 0 || c.falhas > 0) {
      efeitos.push({ action: "companies.enriched", orgId, metadata: { via: "fila", concluidas: c.concluidas, falhas: c.falhas, reagendadas: c.reagendadas } });
    }
  }
  for (const o of rodada.organizacoes) {
    const maps = o.maps.filter((m) => m.efeito);
    if (maps.length > 0) {
      efeitos.push({
        action: "companies.enriched_maps",
        orgId: o.orgId,
        metadata: { empresas: maps.map((m) => ({ company_id: m.companyId, estado: m.estado })), chamadas: o.maps.reduce((s, m) => s + m.chamadas, 0) },
      });
    }
    const site = o.site.filter((x) => x.efeito);
    if (site.length > 0) {
      efeitos.push({
        action: "companies.enriched_site_email",
        orgId: o.orgId,
        metadata: { empresas: site.map((x) => ({ company_id: x.companyId, email: x.email, telefone: x.telefone, novos: x.novos })) },
      });
    }
  }
  return efeitos;
}

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });

  // Sem empresa na fila da Receita nem organização com o interruptor e fila: sai aqui, sem consulta.
  if (await recursoOcioso("enriquecimento")) return ok({ pulado: "recurso_ocioso" }, { requestId });

  const admin = createAdminClient();
  let rodada: ResultadoDaRodada;
  try {
    rodada = await rodarEnriquecimento(admin, new Date());
  } catch (err) {
    logger.error("[cron-enriquecimento-empresas] falhou", { error: err instanceof Error ? err.message : String(err), requestId });
    return fail("internal_error", "Company enrichment run failed.", 500, { requestId });
  }

  const efeitos = efeitosDaRodada(rodada);
  if (efeitos.length > 0) {
    for (const e of efeitos) {
      void audit({ action: e.action, organizationId: e.orgId, bypassedRls: true, requestId, metadata: e.metadata });
    }
  }
  return ok(
    {
      receita: rodada.receita
        ? { consultadas: rodada.receita.consultadas, recuperadas: rodada.receita.recuperadas, pausada: rodada.receita.pausada }
        : null,
      organizacoes: rodada.organizacoes.map((o) => ({
        maps: o.maps.length,
        site: o.site.length,
      })),
      com_efeito: efeitos.length,
    },
    { requestId },
  );
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}
export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}
