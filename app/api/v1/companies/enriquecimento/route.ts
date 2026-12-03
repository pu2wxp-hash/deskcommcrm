import { type NextRequest } from "next/server";

import { requireRole } from "@/lib/auth/require-role";
import {
  configDoEnriquecimentoSchema,
  gravarConfigDoEnriquecimento,
  lerPainelDoEnriquecimento,
} from "@/lib/crm-b2b/enriquecimento-tela";
import { handleRouteError, ok, requestIdOf, seModuloB2bDesligado } from "@/lib/crm-b2b/route-helpers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/companies/enriquecimento — a seção "Enriquecimento" de Empresas
 * (MP1, D11 e D12): interruptor, estado da chave de mapas (nunca a chave), tetos,
 * uso do mês por SKU, filas e o último erro do Google. Só `admin`.
 *
 * `enriquecimento_config`/`enriquecimento_uso` não têm GRANT a `authenticated`:
 * a leitura é pelo cliente admin, filtrando a organização da SESSÃO.
 */
export async function GET(req: NextRequest): Promise<Response> {
  const requestId = requestIdOf(req);
  const desligado = await seModuloB2bDesligado(requestId);
  if (desligado) return desligado;
  const authz = await requireRole("admin", { requestId, resource: "companies" });
  if (!authz.ok) return authz.response;
  try {
    const data = await lerPainelDoEnriquecimento(createAdminClient(), authz.org.orgId);
    return ok(data, { requestId });
  } catch (e) {
    return handleRouteError(e, requestId);
  }
}

/** PATCH — liga/desliga o Maps e o site e ajusta os tetos mensais. Só `admin`. */
export async function PATCH(req: NextRequest): Promise<Response> {
  const requestId = requestIdOf(req);
  const desligado = await seModuloB2bDesligado(requestId);
  if (desligado) return desligado;
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const authz = await requireRole("admin", { requestId, resource: "companies" });
  if (!authz.ok) return authz.response;
  try {
    const mudanca = configDoEnriquecimentoSchema.parse(await req.json());
    const admin = createAdminClient();
    await gravarConfigDoEnriquecimento(admin, authz.org.orgId, authz.user.id, mudanca, requestId);
    return ok(await lerPainelDoEnriquecimento(admin, authz.org.orgId), { requestId });
  } catch (e) {
    return handleRouteError(e, requestId);
  }
}
