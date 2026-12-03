import { describe, expect, it, vi } from "vitest";

/**
 * MP1 (D9): a fila de fotos não varre fichas do Bling que nunca conversaram.
 *
 * `wa_identity` é GERADA a partir do telefone (migration 0122), então toda
 * ficha importada do Bling com celular passaria no `not wa_identity is null` e
 * ocuparia o lote de 25 — a comum criada depois ficaria sem foto. A exclusão
 * tem de estar no FILTRO da consulta (antes do `limit`), não no laço.
 */

const filtrosOr: string[] = [];

vi.mock("@/lib/env", () => ({
  env: { INTERNAL_CRON_SECRET: "segredo-de-teste", INTERNAL_SECRET: "segredo-de-teste" },
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => {
      const cadeia: Record<string, unknown> = {};
      for (const passo of ["select", "not", "eq", "order"]) cadeia[passo] = () => cadeia;
      cadeia.or = (expressao: string) => {
        filtrosOr.push(expressao);
        return cadeia;
      };
      cadeia.limit = async () => ({ data: [], error: null });
      return cadeia;
    },
  }),
}));

import { POST } from "@/app/api/v1/cron/contact-avatars/route";

describe("cron de fotos: fichas do Bling sem conversa ficam fora do lote", () => {
  it("o filtro do lote exclui source=bling sem last_activity_at, junto do prazo da foto", async () => {
    await POST(
      new Request("http://localhost/api/v1/cron/contact-avatars", {
        method: "POST",
        headers: { authorization: "Bearer segredo-de-teste" },
      }) as never,
    );
    expect(filtrosOr).toHaveLength(1);
    const f = filtrosOr[0]!;
    expect(f.startsWith("and(or(avatar_updated_at.is.null,avatar_updated_at.lt.")).toBe(true);
    expect(f).toContain("or(source.is.null,source.neq.bling,last_activity_at.not.is.null)");
  });
});
