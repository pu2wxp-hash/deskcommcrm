/**
 * GET /api/v1/contacts/[id]/pedidos-bling — "Pedidos dos marketplaces (Bling)"
 * da ficha do contato (MP1, D8).
 *
 * Lê `orders` (a projeção dos pedidos que o Bling trouxe, `payload.platform =
 * 'bling'`) em ordem de `ordered_at`, a data do pedido. Separada de "Últimas
 * compras", que lê negócios GANHOS (`/compras`): pedido de marketplace não é
 * negócio, e misturar as duas listas faria cada uma mentir sobre a outra.
 *
 * Sessão + RLS: a organização vem da linha do contato (nunca do corpo) e o
 * filtro por ela é explícito, como em `/compras`. Nada de documento nem de
 * endereço sai daqui — só número, marketplace, conta, situação, valor e data.
 */
import { randomUUID } from "node:crypto";

import { fail, ok } from "@/lib/api/wrappers";
import type { PedidoDoMarketplace } from "@/lib/bling/pedido-da-ficha";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** A janela da seção: o histórico recente, sem paginar. */
const LIMITE = 20;


interface Linha {
  id: string;
  status: string;
  total_cents: number;
  currency: string;
  ordered_at: string;
  payload: { numero?: unknown; numero_loja?: unknown; canal?: unknown; conta?: unknown } | null;
}

const texto = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : typeof v === "number" ? String(v) : null);

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const { id: contactId } = await ctx.params;
  const supabase = await createClient();
  const {
    data: { user },
    error: authErr,
  } = await supabase.auth.getUser();
  if (authErr || !user) return fail("unauthenticated", "Auth required.", 401, { requestId });

  const { data: escopo, error: escopoErr } = await supabase
    .from("contacts")
    .select("organization_id")
    .eq("id", contactId)
    .maybeSingle();
  if (escopoErr) return fail("internal_error", escopoErr.message, 500, { requestId });
  if (!escopo) return fail("not_found", "Contato não encontrado.", 404, { requestId });

  const { data, error } = await supabase
    .from("orders")
    .select("id, status, total_cents, currency, ordered_at, payload")
    .eq("organization_id", escopo.organization_id)
    .eq("contact_id", contactId)
    .eq("payload->>platform", "bling")
    .order("ordered_at", { ascending: false })
    .limit(LIMITE);
  if (error) return fail("internal_error", error.message, 500, { requestId });

  const pedidos: PedidoDoMarketplace[] = ((data ?? []) as Linha[]).map((l) => ({
    id: l.id,
    numero: texto(l.payload?.numero_loja) ?? texto(l.payload?.numero),
    marketplace: texto(l.payload?.canal),
    conta: texto(l.payload?.conta),
    status: l.status,
    total_cents: l.total_cents,
    currency: l.currency,
    ordered_at: l.ordered_at,
  }));
  return ok(pedidos, { requestId });
}
