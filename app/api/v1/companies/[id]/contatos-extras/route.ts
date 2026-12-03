import { type NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { copiarContatoExtraParaFicha, copiarParaFichaSchema } from "@/lib/crm-b2b/enriquecimento-tela";
import { fail, handleRouteError, ok, requestIdOf, seModuloB2bDesligado } from "@/lib/crm-b2b/route-helpers";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/v1/companies/:id/contatos-extras — copia UM item de "Outros contatos
 * encontrados" para a ficha de um contato da empresa (MP1, D11.5). Piso `agent`.
 * O valor tem de estar na lista da empresa; a escrita é pelo cliente da sessão
 * (RLS), e a organização vem da sessão, nunca do corpo.
 */
export async function POST(req: NextRequest, { params }: Ctx): Promise<Response> {
  const requestId = requestIdOf(req);
  const desligado = await seModuloB2bDesligado(requestId);
  if (desligado) return desligado;
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const authz = await requireRole("agent", { requestId, resource: "companies" });
  if (!authz.ok) return authz.response;
  const { id } = await params;
  try {
    const entrada = copiarParaFichaSchema.parse(await req.json());
    const r = await copiarContatoExtraParaFicha(await createClient(), authz.org.orgId, id, entrada);
    if (!r.ok) return fail(r.codigo, r.mensagem, r.status, { requestId });
    void audit({
      organizationId: authz.org.orgId,
      actorUserId: authz.user.id,
      action: "contact.updated",
      resourceType: "contacts",
      resourceId: entrada.contact_id,
      requestId,
      metadata: { origem: "contatos_extras", company_id: id, tipo: entrada.tipo, onde: r.onde },
    });
    return ok({ onde: r.onde }, { requestId });
  } catch (e) {
    return handleRouteError(e, requestId);
  }
}
