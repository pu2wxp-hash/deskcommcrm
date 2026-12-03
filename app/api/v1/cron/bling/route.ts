/**
 * GET/POST /api/v1/cron/bling — compradores dos marketplaces (MP1, D12).
 *
 * Uma rodada por minuto (`docker/scheduler/entrypoint.sh`), 45 s de orçamento
 * em rodízio entre as organizações com o Bling conectado ou com fila do
 * "Levar ao funil" (`lib/bling/rodada.ts`). Organizações paradas ficam fora.
 * Auditoria só quando a execução escreveu fora de `bling_*` (fichas, funil,
 * negócios): uma linha `bling.run_completed` por organização com efeito.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import type { ResultadoDaExecucao } from "@/lib/bling/motor";
import { rodarBling } from "@/lib/bling/rodada";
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
  "let resultados",
  "try",
  "const comEfeito",
  "if (comEfeito.length > 0)",
  "return",
] as const;
void PASSOS_DEPOIS_DO_PORTAO;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  if (!autorizaCron(req)) return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });

  // Instalação sem conexão com o Bling e sem fila do funil sai aqui, sem consulta.
  if (await recursoOcioso("bling")) return ok({ pulado: "recurso_ocioso" }, { requestId });

  const admin = createAdminClient();
  let resultados: ResultadoDaExecucao[];
  try {
    resultados = await rodarBling(admin, new Date());
  } catch (err) {
    logger.error("[cron-bling] falhou", { error: err instanceof Error ? err.message : String(err), requestId });
    return fail("internal_error", "Bling run failed.", 500, { requestId });
  }

  const comEfeito = resultados.filter((r) => r.efeito);
  if (comEfeito.length > 0) {
    for (const r of comEfeito) {
      void audit({
        action: "bling.run_completed",
        organizationId: r.orgId,
        bypassedRls: true,
        requestId,
        metadata: { fase: r.fase, chamadas: r.chamadas, contagens: r.contagens, negocios_criados: r.negociosCriados },
      });
    }
  }
  return ok(
    {
      organizacoes: resultados.length,
      com_efeito: comEfeito.length,
      execucoes: resultados.map((r) => ({ fase: r.fase, efeito: r.efeito, chamadas: r.chamadas, erro: r.erro })),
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
