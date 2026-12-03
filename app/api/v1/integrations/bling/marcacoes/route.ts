/**
 * GET /api/v1/integrations/bling/marcacoes — as marcações `mkt`/`mkt:*` em uso
 * na organização, para o menu de etiquetas da lista de Contatos (MP1, D3).
 *
 * Fonte PRÓPRIA de propósito: a sugestão de `contact-tags` exclui `mkt:` e
 * `enr:` (para não dominar a lista nem pesar a consulta), e o menu de filtro
 * ainda precisa oferecê-las. Leitura só — qualquer papel que vê contatos.
 * A organização vem da sessão; a consulta filtra `organization_id`.
 */
import { randomUUID } from "node:crypto";

import { ok, fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Fichas lidas por página e teto de páginas: o vocabulário `mkt:` é pequeno. */
const POR_PAGINA = 1000;
const PAGINAS = 10;

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "contacts" });
  if (!authz.ok) return authz.response;
  const db = createAdminClient();
  const marcacoes = new Set<string>();
  for (let p = 0; p < PAGINAS; p += 1) {
    const { data, error } = await db
      .from("contacts")
      .select("tags")
      .eq("organization_id", authz.org.orgId)
      .contains("tags", ["mkt"])
      .order("id")
      .range(p * POR_PAGINA, (p + 1) * POR_PAGINA - 1);
    if (error) {
      logger.error("bling: leitura das marcações mkt falhou", { requestId, orgId: authz.org.orgId, cause: error.message });
      return fail("internal_error", "Não foi possível carregar as marcações.", 500, { requestId });
    }
    const linhas = (data ?? []) as { tags: string[] | null }[];
    for (const l of linhas) for (const t of l.tags ?? []) if (t === "mkt" || t.startsWith("mkt:")) marcacoes.add(t);
    if (linhas.length < POR_PAGINA) break;
  }
  return ok([...marcacoes].sort(), { requestId });
}
