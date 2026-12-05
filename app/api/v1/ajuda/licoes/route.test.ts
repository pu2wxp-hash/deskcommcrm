import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { AULAS_POR_TELA } from "@/lib/ajuda/aulas-por-tela.gerado";

import { GET } from "./route";

/**
 * GET /api/v1/ajuda/licoes — as aulas da tela do botão "Aprenda aqui" (F6, E1).
 * Piso viewer, sem efeito, sem o filtro do menu; rota sem módulo responde
 * `modulo: null` (o painel diz "Ainda não há aulas para esta tela").
 */
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));

const ORG = "22222222-2222-4222-8222-222222222222";
const pedir = (rota: string | null) =>
  GET(
    new Request(
      `http://x/api/v1/ajuda/licoes${rota === null ? "" : `?rota=${encodeURIComponent(rota)}`}`,
    ),
  );

beforeEach(() => {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: ORG, name: "Org", role: "agent" },
    user: { id: "u" },
  } as never);
});

describe("GET /api/v1/ajuda/licoes", () => {
  it("devolve o módulo da tela com N aulas, ícone, cor e passos sem link", async () => {
    const res = await pedir("/app/connections");
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as {
      data: { modulo: { titulo: string; aulas: Array<Record<string, unknown>> } };
    };
    expect(data.modulo.titulo).toBe("Conexões");
    expect(data.modulo.aulas).toHaveLength(AULAS_POR_TELA["/app/connections"]!);
    const primeira = data.modulo.aulas[0]!;
    expect(primeira).toMatchObject({
      chave: "conexoes/conhecendo-a-tela",
      icone: "olho",
      cor: "#2563eb",
    });
    const passos = primeira.passos as Array<Record<string, unknown>>;
    expect(Object.keys(passos[0]!).sort()).toEqual(["id", "texto", "titulo"]);
    expect(vi.mocked(requireRole)).toHaveBeenCalledWith("viewer", expect.anything());
  });

  it("rota sem módulo: 200 com modulo null", async () => {
    const res = await pedir("/app/settings");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { modulo: unknown } }).data.modulo).toBeNull();
  });

  it.each([null, "", "/admin/sistema", "https://fora.example/app", "/app/x?y=1"])(
    "rota inválida %s → 422",
    async (rota) => {
      expect((await pedir(rota)).status).toBe(422);
    },
  );

  it("sem sessão: a resposta do portão", async () => {
    vi.mocked(requireRole).mockResolvedValueOnce({
      ok: false,
      response: NextResponse.json({ error: { code: "unauthenticated" } }, { status: 401 }),
    } as never);
    expect((await pedir("/app/connections")).status).toBe(401);
  });
});
