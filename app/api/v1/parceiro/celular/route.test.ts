import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Critérios 256 (conferência), 257 (disponibilidade) e 258 (chave, proxy e limite),
 * pelo lado HTTP. Roda DE VERDADE: a porta da consulta de assinaturas (com o balde
 * próprio), a conferência da chave por hash, o Zod do corpo e a montagem dos
 * achados. Simulados: o cliente de admin e o limite de taxa. O plano da consulta
 * (índice) e a escrita da anotação são provados no `test:db`
 * (`tests/invariants/confirmacao-por-mensagem.test.ts`).
 */
const h = vi.hoisted(() => ({
  config: new Map<string, string>(),
  modulo: true,
  sessao: null as Record<string, unknown> | null,
  orgStatus: "active" as string | null,
  mensagens: [] as Array<Record<string, unknown>>,
  filtrosDasMensagens: [] as Array<[string, string, unknown]>,
  escritas: 0,
  falhas: 0,
  consultas: new Map<string, number>(),
}));

vi.mock("@/lib/env", () => ({
  env: { INTERNAL_SECRET: "segredo-interno-de-teste-com-mais-de-16" },
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => h.modulo) }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  peekRateLimit: vi.fn(async () => h.falhas),
  checkRateLimit: vi.fn(async (balde: string, limite: number) => {
    if (balde.includes(":falha:")) {
      h.falhas += 1;
      return { allowed: h.falhas <= limite, count: h.falhas, limit: limite, window_sec: 60 };
    }
    const n = (h.consultas.get(balde) ?? 0) + 1;
    h.consultas.set(balde, n);
    return { allowed: n <= limite, count: n, limit: limite, window_sec: 60 };
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from(tabela: string) {
      const nenhumaEscrita = () => {
        h.escritas += 1;
        return Promise.resolve({ error: null });
      };
      if (tabela === "platform_config") {
        return {
          select: () => ({
            in: async () => ({
              data: [...h.config].map(([chave, valor]) => ({ chave, valor })),
              error: null,
            }),
            eq: (_c: string, chave: string) => ({
              maybeSingle: async () => ({
                data: h.config.has(chave) ? { valor: h.config.get(chave) } : null,
                error: null,
              }),
            }),
          }),
          upsert: nenhumaEscrita,
          update: nenhumaEscrita,
        };
      }
      if (tabela === "channel_sessions") {
        const q = { eq: () => q, is: () => q, maybeSingle: async () => ({ data: h.sessao, error: null }) };
        return { select: () => q };
      }
      if (tabela === "organizations") {
        const q = {
          eq: () => q,
          maybeSingle: async () => ({
            data: h.orgStatus === null ? null : { status: h.orgStatus },
            error: null,
          }),
        };
        return { select: () => q };
      }
      if (tabela === "messages") {
        const filtro = (tipo: string) => (c: string, v: unknown) => (
          h.filtrosDasMensagens.push([tipo, c, v]),
          q
        );
        const q: Record<string, unknown> = {
          eq: filtro("eq"),
          gte: filtro("gte"),
          in: filtro("in"),
          order: filtro("order"),
          limit: async () => ({ data: h.mensagens, error: null }),
        };
        return {
          select: (colunas: string) => (h.filtrosDasMensagens.push(["select", colunas, null]), q),
          update: nenhumaEscrita,
          insert: nenhumaEscrita,
        };
      }
      throw new Error(`tabela inesperada: ${tabela}`);
    },
    rpc: vi.fn(async () => {
      h.escritas += 1;
      return { data: null, error: null };
    }),
  }),
}));

import { GET as getAssinaturas } from "../assinaturas/route";
import {
  gerarChave,
  LINHA_DO_HASH,
  LINHA_DO_PROVEDOR,
  MARCA_DESLIGADA,
} from "@/lib/cobranca/consulta-de-assinaturas";
import { LINHA_DA_CONFIRMACAO } from "@/lib/confirmacao-por-mensagem/configuracao";

import { POST as conferir } from "./conferir/route";
import { GET } from "./route";

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const SESSAO = "bbbbbbbb-0000-4000-8000-000000000001";
let chave: string;

function get(qs = "", auth: string | null = `Bearer ${chave}`) {
  const headers = new Headers({ "x-forwarded-for": "198.51.100.9" });
  if (auth) headers.set("authorization", auth);
  return GET(new NextRequest(`https://crm.exemplo.test/api/v1/parceiro/celular${qs}`, { headers }));
}

function post(corpo: unknown, auth: string | null = `Bearer ${chave}`) {
  const headers = new Headers({
    "x-forwarded-for": "198.51.100.9",
    "content-type": "application/json",
  });
  if (auth) headers.set("authorization", auth);
  return conferir(
    new NextRequest("https://crm.exemplo.test/api/v1/parceiro/celular/conferir", {
      method: "POST",
      headers,
      body: JSON.stringify(corpo),
    }),
  );
}

beforeEach(() => {
  const nova = gerarChave();
  chave = nova.texto;
  h.config = new Map([
    [LINHA_DO_HASH, nova.hash],
    [LINHA_DO_PROVEDOR, "custom:pacote"],
    [
      LINHA_DA_CONFIRMACAO,
      JSON.stringify({
        organization_id: ORG,
        channel_session_id: SESSAO,
        frase: "Confirmar meu cadastro no Sistema X",
      }),
    ],
  ]);
  h.modulo = true;
  h.sessao = { status: "WORKING", phone_number: "5511912345678", provider: "waha" };
  h.orgStatus = "active";
  h.mensagens = [];
  h.filtrosDasMensagens = [];
  h.escritas = 0;
  h.falhas = 0;
  h.consultas = new Map();
});

describe("GET /api/v1/parceiro/celular — disponibilidade (critério 257)", () => {
  it("tudo valendo → o número da sessão escolhida", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { numero_de_confirmacao: "+5511912345678" } });
  });

  const nulos: Array<[string, () => void]> = [
    ["módulo desligado", () => void (h.modulo = false)],
    [
      "frase vazia",
      () =>
        void h.config.set(
          LINHA_DA_CONFIRMACAO,
          JSON.stringify({ organization_id: ORG, channel_session_id: SESSAO, frase: " - " }),
        ),
    ],
    ["nenhum número escolhido", () => void h.config.delete(LINHA_DA_CONFIRMACAO)],
    [
      "sessão fora de WORKING",
      () =>
        void (h.sessao = {
          status: "SCAN_QR_CODE",
          phone_number: "5511912345678",
          provider: "waha",
        }),
    ],
    ["sessão apagada", () => void (h.sessao = null)],
    ["organização suspensa", () => void (h.orgStatus = "suspended")],
  ];
  for (const [nome, preparar] of nulos) {
    it(`${nome} → null`, async () => {
      preparar();
      const res = await get();
      expect(res.status).toBe(200);
      expect((await res.json()).data).toEqual({ numero_de_confirmacao: null });
    });
  }
});

describe("a porta: chave, proxy e limite (critério 258)", () => {
  it("chave nunca configurada → 404", async () => {
    h.config.delete(LINHA_DO_HASH);
    h.config.delete(LINHA_DO_PROVEDOR);
    expect((await get()).status).toBe(404);
    expect((await post({ tokens: ["ABCD2345"] })).status).toBe(404);
  });

  it("chave errada → 401", async () => {
    expect((await get("", `Bearer ${gerarChave().texto}`)).status).toBe(401);
    expect((await post({ tokens: ["ABCD2345"] }, `Bearer ${gerarChave().texto}`)).status).toBe(401);
  });

  it("consulta desligada → 401 (desligar a consulta desliga a confirmação)", async () => {
    h.config.set(LINHA_DO_HASH, MARCA_DESLIGADA);
    expect((await get()).status).toBe(401);
  });

  it("chave na query → 400, sem autenticar", async () => {
    const res = await get(`?chave=${encodeURIComponent(chave)}`);
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("auth_in_query_forbidden");
  });

  it("a 61ª chamada no minuto → 429; a consulta de assinaturas continua respondendo no mesmo minuto", async () => {
    for (let i = 0; i < 60; i++) expect((await get()).status).toBe(200);
    const res = await get();
    expect(res.status).toBe(429);
    expect(res.headers.get("x-ratelimit-limit")).toBe("60");
    expect(res.headers.get("retry-after")).toBe("60");
    expect(h.consultas.get("parceiro_celular:consultas")).toBe(61);
    expect(h.consultas.has("parceiro_assinaturas:consultas")).toBe(false);

    const assinaturas = await getAssinaturas(
      new NextRequest("https://crm.exemplo.test/api/v1/parceiro/assinaturas", {
        headers: new Headers({
          "x-forwarded-for": "198.51.100.9",
          authorization: `Bearer ${chave}`,
        }),
      }),
    );
    expect(assinaturas.status).not.toBe(429);
    expect(h.consultas.get("parceiro_assinaturas:consultas")).toBe(1);
  });
});

describe("POST /api/v1/parceiro/celular/conferir (critério 256)", () => {
  it("só os tokens achados voltam; o de menor created_at vence; nada além de token, número e hora", async () => {
    // Já ordenadas por created_at, como o banco devolve (`order` ascendente).
    h.mensagens = [
      {
        created_at: "2026-12-08T10:00:00+00:00",
        anotacao: { token: "ABCD2345", numero: "+5511987654321" },
      },
      {
        created_at: "2026-12-08T10:00:05+00:00",
        anotacao: { token: "ABCD2345", numero: "+5521900000000" },
      },
      { created_at: "2026-12-08T10:01:00+00:00", anotacao: { token: "WXYZ2345", numero: null } },
    ];
    const res = await post({ tokens: ["ABCD2345", "WXYZ2345", "QQQQ2345"] });
    expect(res.status).toBe(200);
    const corpo = await res.json();
    expect(corpo).toEqual({
      data: {
        achados: [
          { token: "ABCD2345", numero: "+5511987654321", recebido_em: "2026-12-08T10:00:00.000Z" },
          { token: "WXYZ2345", numero: null, recebido_em: "2026-12-08T10:01:00.000Z" },
        ],
      },
    });
    expect(JSON.stringify(corpo)).not.toMatch(/conversation|contact|message_id|nome|body|texto/i);
  });

  it("procura na organização e sessão escolhidas, de entrada, nas últimas 24 h, pelo token anotado", async () => {
    await post({ tokens: ["ABCD2345"] });
    const f = h.filtrosDasMensagens;
    expect(f).toContainEqual([
      "select",
      "created_at, anotacao:metadata->confirmacao_por_mensagem",
      null,
    ]);
    expect(f).toContainEqual(["eq", "organization_id", ORG]);
    expect(f).toContainEqual(["eq", "direction", "inbound"]);
    expect(f).toContainEqual(["eq", "channel_session_id", SESSAO]);
    expect(f).toContainEqual(["in", "metadata->confirmacao_por_mensagem->>token", ["ABCD2345"]]);
    const desde = f.find(([t, c]) => t === "gte" && c === "sent_at")?.[2] as string;
    expect(Date.now() - new Date(desde).getTime()).toBeGreaterThan(24 * 60 * 60 * 1000 - 60_000);
  });

  for (const tokens of [
    ["abcd2345"],
    ["ABCD-2345"],
    ["ABCD234"],
    ["ABCD2340"],
    [],
    Array.from({ length: 201 }, () => "ABCD2345"),
  ]) {
    it(`token fora do alfabeto ou do tamanho → 400 (${JSON.stringify(tokens).slice(0, 24)})`, async () => {
      const res = await post({ tokens });
      expect(res.status).toBe(400);
    });
  }

  it("com a confirmação desligada, responde sem achados", async () => {
    h.modulo = false;
    h.mensagens = [
      {
        created_at: "2026-12-08T10:00:00+00:00",
        anotacao: { token: "ABCD2345", numero: "+5511987654321" },
      },
    ];
    expect((await (await post({ tokens: ["ABCD2345"] })).json()).data).toEqual({ achados: [] });
  });

  it("a rota não grava nada", async () => {
    h.mensagens = [
      {
        created_at: "2026-12-08T10:00:00+00:00",
        anotacao: { token: "ABCD2345", numero: "+5511987654321" },
      },
    ];
    await post({ tokens: ["ABCD2345"] });
    await get();
    expect(h.escritas).toBe(0);
  });
});
