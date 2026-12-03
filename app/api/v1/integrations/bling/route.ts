/**
 * GET   /api/v1/integrations/bling — o retrato da tela Integrações › Bling (admin).
 * PATCH /api/v1/integrations/bling — mapas de lojas, situações, famílias,
 *       faixas e teto diário (admin). Mudar a classificação abre geração nova
 *       e marca recálculo de tudo (`lib/bling/tela.ts`).
 *
 * A organização vem da sessão (`requireRole`), nunca do corpo. Nada devolvido
 * carrega token, credencial ou documento.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { configSchema, gravarConfig, retratoDoBling } from "@/lib/bling/tela";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "bling" });
  if (!authz.ok) return authz.response;
  const retrato = await retratoDoBling(createAdminClient(), authz.org.orgId);
  return ok(retrato, { requestId });
}

export async function PATCH(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "bling" });
  if (!authz.ok) return authz.response;
  const denied = await requireSupportWrite(authz.org.orgId);
  if (denied) return denied;
  const corpo = configSchema.safeParse(await req.json().catch(() => null));
  if (!corpo.success) return fail("validation_failed", "Configuração inválida.", 422, { requestId, details: corpo.error.flatten() });
  try {
    const r = await gravarConfig(createAdminClient(), authz.org.orgId, corpo.data);
    void audit({
      action: "bling.config_updated",
      organizationId: authz.org.orgId,
      actorUserId: authz.user.id,
      requestId,
      metadata: { campos: Object.keys(corpo.data), recalcula: r.recalcula },
    });
    return ok(r, { requestId });
  } catch (e) {
    if (e instanceof Error && e.message === "sem_estado") return fail("conflict", "Conecte o Bling antes de configurar.", 409, { requestId });
    throw e;
  }
}
