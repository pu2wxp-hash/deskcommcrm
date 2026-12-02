import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * F4 critério 220 — a rota da consulta de assinaturas, pelo lado HTTP.
 *
 * Roda DE VERDADE: o portão (`_porta.ts`), a conferência da chave por hash, o
 * cursor assinado e a montagem do retrato. Simulados: o cliente de admin (a linha
 * de `platform_config`, a função SQL e os planos) e o limite de taxa. O que a
 * função SQL decide (desde, dono, apagada, isenta) é provado no `test:db`
 * (`tests/invariants/consulta-de-assinaturas.test.ts`).
 */
const h = vi.hoisted(() => ({
  config: new Map<string, string>(),
  linhas: [] as Array<Record<string, unknown>>,
  rpc: vi.fn(),
  upserts: [] as Array<Record<string, unknown>>,
  falhas: 0,
  consultas: 0,
  configFalha: false,
}));

vi.mock("@/lib/env", () => ({ env: { INTERNAL_SECRET: "segredo-interno-de-teste-com-mais-de-16" } }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  peekRateLimit: vi.fn(async () => h.falhas),
  checkRateLimit: vi.fn(async (balde: string, limite: number) => {
    if (balde.includes(":falha:")) {
      h.falhas += 1;
      return { allowed: h.falhas <= limite, count: h.falhas, limit: limite, window_sec: 60 };
    }
    h.consultas += 1;
    return { allowed: h.consultas <= limite, count: h.consultas, limit: limite, window_sec: 60 };
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(tabela: string) {
      if (tabela === "platform_config") {
        return {
          select: () => ({
            in: async () =>
              h.configFalha
                ? { data: null, error: { code: "08006" } }
                : { data: [...h.config].map(([chave, valor]) => ({ chave, valor })), error: null },
          }),
          upsert: async (linha: Record<string, unknown>) => {
            h.upserts.push(linha);
            return { error: null };
          },
        };
      }
      if (tabela === "cobranca_planos") {
        return {
          select: () => ({
            order: async () => ({
              data: [{ id: "p1", nome: "Essencial", max_assentos: 3, max_canais: 1, arquivado_em: null, preco_cents: 9700 }],
              error: null,
            }),
          }),
        };
      }
      throw new Error(`tabela inesperada: ${tabela}`);
    },
    rpc: h.rpc,
  }),
}));

import { emitirCursor, gerarChave, hashDaChave, LINHA_DA_ULTIMA, LINHA_DO_HASH, LINHA_DO_PROVEDOR, MARCA_DESLIGADA } from "@/lib/cobranca/consulta-de-assinaturas";

import { POST as conferir } from "./conferir/route";
import { GET } from "./route";

const ORG_A = "aaaaaaaa-0000-4000-8000-000000000001";
const ORG_B = "aaaaaaaa-0000-4000-8000-000000000002";
const FANTASMA = "aaaaaaaa-0000-4000-8000-0000000000ff";
const LIDO = "2026-12-02T10:00:00.000Z";

function linha(id: string, extra: Record<string, unknown> = {}) {
  return {
    organization_id: id, apagada: false, nome: `Empresa ${id.slice(-1)}`, lido_em: LIDO,
    atualizado_em: `2026-12-02T09:0${id.slice(-1)}:00.000Z`, sujeito: `sujeito-${id.slice(-1)}`,
    isenta: false, plano_id: "p1", estado: "trial", trial_ate: "2026-12-16T00:00:00.000Z", ja_pagou: false,
    suspensa: false, tipo_de_suspensao: null, ...extra,
  };
}

let chave: string;

function get(qs = "", auth: string | null = `Bearer ${chave}`) {
  const headers = new Headers({ "x-forwarded-for": "198.51.100.9" });
  if (auth) headers.set("authorization", auth);
  return GET(new NextRequest(`https://crm.exemplo.test/api/v1/parceiro/assinaturas${qs}`, { headers }));
}

function post(corpo: unknown, auth: string | null = `Bearer ${chave}`) {
  const headers = new Headers({ "x-forwarded-for": "198.51.100.9", "content-type": "application/json" });
  if (auth) headers.set("authorization", auth);
  return conferir(new NextRequest("https://crm.exemplo.test/api/v1/parceiro/assinaturas/conferir", { method: "POST", headers, body: JSON.stringify(corpo) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  const nova = gerarChave();
  chave = nova.texto;
  h.config = new Map([
    [LINHA_DO_HASH, nova.hash],
    [LINHA_DO_PROVEDOR, "custom:pacote"],
  ]);
  h.linhas = [linha(ORG_A), linha(ORG_B)];
  h.rpc.mockImplementation(async (_nome: string, args: { p_limite: number; p_ids: string[] | null }) => ({
    data: args.p_ids === null ? h.linhas.slice(0, args.p_limite) : h.linhas,
    error: null,
  }));
  h.upserts = [];
  h.falhas = 0;
  h.consultas = 0;
  h.configFalha = false;
});

describe("GET /api/v1/parceiro/assinaturas — o portão", () => {
  it("sem chave configurada (nunca gerada) → 404, no wrapper fail()", async () => {
    h.config.clear();
    const res = await get();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found", message: "Not found." } });
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("chave errada → 401", async () => {
    const res = await get("", `Bearer ${gerarChave().texto}`);
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("unauthenticated");
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("sem Authorization → 401", async () => {
    expect((await get("", null)).status).toBe(401);
  });

  it("uma chave `dsk_` (de organização) nunca autentica aqui", async () => {
    expect((await get("", "Bearer dsk_qualquercoisaqualquercoisaqualquercoisaqualquer")).status).toBe(401);
  });

  it("depois de Desligar (hash trocado pela marca) → 401, não 404", async () => {
    h.config.set(LINHA_DO_HASH, MARCA_DESLIGADA);
    const res = await get();
    expect(res.status).toBe(401);
  });

  for (const qs of [`?chave=QUALQUER`, `?token=x`, `?api_key=x`, `?desde=2026-01-01T00:00:00Z&x=csa_vazou`]) {
    it(`chave na query (${qs.slice(0, 18)}…) → 400, sem autenticar nem ler a configuração`, async () => {
      const res = await get(qs.replace("QUALQUER", encodeURIComponent(chave)));
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe("auth_in_query_forbidden");
      expect(h.rpc).not.toHaveBeenCalled();
    });
  }

  it("10 falhas por IP → 429 com Retry-After, antes de conferir a chave", async () => {
    h.falhas = 10;
    const res = await get();
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
  });

  it("acima de 120 consultas autenticadas por minuto → 429", async () => {
    h.consultas = 120;
    const res = await get();
    expect(res.status).toBe(429);
    expect(res.headers.get("x-ratelimit-limit")).toBe("120");
  });

  it("o banco não responde → 503, no wrapper", async () => {
    h.configFalha = true;
    const res = await get();
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("internal_error");
  });
});

describe("GET /api/v1/parceiro/assinaturas — o retrato", () => {
  it("devolve planos e empresas no contrato, sem e-mail, documento nem preço", async () => {
    const res = await get("?desde=2026-12-01T00:00:00Z");
    expect(res.status).toBe(200);
    const corpo = await res.json();
    expect(corpo.data.planos).toEqual([{ id: "p1", nome: "Essencial", max_assentos: 3, max_canais: 1, arquivado: false }]);
    expect(corpo.data.empresas[0]).toEqual({
      id: ORG_A,
      nome: "Empresa 1",
      apagada: false,
      lido_em: LIDO,
      atualizado_em: "2026-12-02T09:01:00.000Z",
      dono: { provedor: "custom:pacote", sujeito: "sujeito-1" },
      assinatura: { isenta: false, plano_id: "p1", estado: "trial", trial_ate: "2026-12-16T00:00:00.000Z", ja_pagou: false },
      operacao: { suspensa: false, tipo_de_suspensao: null },
    });
    expect(JSON.stringify(corpo)).not.toMatch(/email|@|cnpj|cpf|documento|preco|price|asaas|cus_/i);
    expect(h.rpc).toHaveBeenCalledWith("fn_parceiro_assinaturas_desde", expect.objectContaining({ p_desde: "2026-12-01T00:00:00Z", p_ids: null, p_provedor: "custom:pacote" }));
  });

  it("empresa isenta → assinatura { isenta: true }; sem sujeito → dono null; suspensa por cobrança leva o tipo", async () => {
    h.linhas = [linha(ORG_A, { isenta: true, plano_id: null, estado: null }), linha(ORG_B, { sujeito: null, suspensa: true, tipo_de_suspensao: "cobranca" })];
    const { data } = await (await get()).json();
    expect(data.empresas[0].assinatura).toEqual({ isenta: true });
    expect(data.empresas[1].dono).toBeNull();
    expect(data.empresas[1].operacao).toEqual({ suspensa: true, tipo_de_suspensao: "cobranca" });
  });

  it("paginação: limite+1 decide has_more; o cursor emitido é o par da última linha e, de volta, ignora o desde", async () => {
    const primeira = await (await get("?limite=1&desde=2026-12-01T00:00:00Z")).json();
    expect(h.rpc).toHaveBeenLastCalledWith("fn_parceiro_assinaturas_desde", expect.objectContaining({ p_limite: 2 }));
    expect(primeira.data.empresas.map((e: { id: string }) => e.id)).toEqual([ORG_A]);
    expect(primeira.meta.has_more).toBe(true);
    expect(primeira.meta.cursor).toBe(emitirCursor({ em: "2026-12-02T09:01:00.000Z", id: ORG_A }));
    await get(`?limite=1&desde=2026-12-01T00:00:00Z&cursor=${encodeURIComponent(primeira.meta.cursor)}`);
    expect(h.rpc).toHaveBeenLastCalledWith(
      "fn_parceiro_assinaturas_desde",
      expect.objectContaining({ p_desde: null, p_apos_em: "2026-12-02T09:01:00.000Z", p_apos_id: ORG_A }),
    );
    const ultima = await (await get("?limite=5")).json();
    expect(ultima.meta).toEqual({ cursor: null, has_more: false });
  });

  it("cursor adulterado → 400 invalid_cursor (assinatura trocada, carga trocada, lixo)", async () => {
    const bom = emitirCursor({ em: "2026-12-02T09:01:00.000Z", id: ORG_A });
    const [carga, assinatura] = bom.split(".");
    const outraCarga = Buffer.from(`2026-12-02T09:01:00.000Z|${ORG_B}`).toString("base64url");
    for (const ruim of [`${carga}.${"0".repeat(64)}`, `${outraCarga}.${assinatura}`, "nao-e-cursor"]) {
      const res = await get(`?cursor=${encodeURIComponent(ruim)}`);
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe("invalid_cursor");
    }
  });

  it("limite fora de 1..200 e desde que não é ISO → 400", async () => {
    expect((await get("?limite=201")).status).toBe(400);
    expect((await get("?limite=0")).status).toBe(400);
    expect((await get("?desde=ontem")).status).toBe(400);
  });

  it("a situação é gravada no máximo uma vez por minuto", async () => {
    await get();
    expect(h.upserts).toHaveLength(1);
    expect(h.upserts[0]).toMatchObject({ chave: LINHA_DA_ULTIMA, eh_segredo: false });
    h.config.set(LINHA_DA_ULTIMA, JSON.stringify({ em: new Date().toISOString(), quantidade: 2 }));
    await get();
    expect(h.upserts).toHaveLength(1);
  });

  it("a chave nunca vai ao banco em texto: só o hash está na configuração", () => {
    expect(h.config.get(LINHA_DO_HASH)).toBe(hashDaChave(chave));
    expect([...h.config.values()].join(" ")).not.toContain(chave);
  });
});

describe("POST /api/v1/parceiro/assinaturas/conferir", () => {
  it("id inexistente → { id, apagada: true, lido_em }; os outros, o retrato inteiro", async () => {
    h.linhas = [linha(ORG_A), { organization_id: FANTASMA, apagada: true, lido_em: LIDO }];
    const res = await post({ ids: [ORG_A, FANTASMA] });
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.empresas[1]).toEqual({ id: FANTASMA, apagada: true, lido_em: LIDO });
    expect(data.empresas[0].apagada).toBe(false);
    expect(h.rpc).toHaveBeenCalledWith("fn_parceiro_assinaturas_desde", expect.objectContaining({ p_ids: [ORG_A, FANTASMA] }));
  });

  it("mais de 200 ids, id que não é uuid ou corpo vazio → 4xx de validação, sem ler o banco", async () => {
    const muitos = Array.from({ length: 201 }, (_, i) => `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, "0")}`);
    for (const corpo of [{ ids: muitos }, { ids: ["nao-uuid"] }, {}]) {
      const res = await post(corpo);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    }
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("o mesmo portão: sem chave configurada 404, chave errada 401", async () => {
    expect((await post({ ids: [ORG_A] }, `Bearer ${gerarChave().texto}`)).status).toBe(401);
    h.config.clear();
    expect((await post({ ids: [ORG_A] })).status).toBe(404);
  });
});
