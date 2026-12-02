import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * F4 critério 222 (unitário) — Cobrança › Outro sistema.
 *
 * O portão roda DE VERDADE (`escritaDeAdminOuRecusa` → `requirePlatformAdmin`), e a
 * rota da consulta também: action e rota dividem a MESMA `platform_config` em
 * memória, então "Desligar faz a rota dar 401" é medido de ponta a ponta no
 * processo. Simulados: o cliente do Supabase, o `redirect` do Next, a auditoria, o
 * logger, o limite de taxa e a leitura do módulo de cobrança.
 */
const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  headers: vi.fn(),
  loadAuthUser: vi.fn(),
  mfaEmDividaEstrita: vi.fn(),
  getUser: vi.fn(),
  linhaDoPlatformAdmin: vi.fn(),
  listProviders: vi.fn(),
  moduloLigado: vi.fn(),
  config: new Map<string, string>(),
  upserts: [] as Array<Record<string, unknown>>,
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("next/navigation", () => ({
  redirect: (destino: string) => {
    throw Object.assign(new Error(`NEXT_REDIRECT:${destino}`), { digest: `NEXT_REDIRECT;${destino}` });
  },
}));
vi.mock("@/lib/env", () => ({ env: { INTERNAL_SECRET: "segredo-interno-de-teste-com-mais-de-16" } }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: mocks.moduloLigado }));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({
  peekRateLimit: vi.fn(async () => 0),
  checkRateLimit: vi.fn(async (_b: string, limite: number) => ({ allowed: true, count: 1, limit: limite, window_sec: 60 })),
}));
vi.mock("@/lib/auth/server", () => ({
  loadAuthUser: mocks.loadAuthUser,
  mfaEmDividaEstrita: mocks.mfaEmDividaEstrita,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      getUser: mocks.getUser,
      mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal2" } }) },
    },
    from: () => {
      const cadeia = {
        select: () => cadeia,
        eq: () => cadeia,
        is: () => cadeia,
        maybeSingle: async () => ({ data: mocks.linhaDoPlatformAdmin(), error: null }),
      };
      return cadeia;
    },
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    auth: { admin: { customProviders: { listProviders: mocks.listProviders } } },
    from(tabela: string) {
      if (tabela === "platform_config") {
        return {
          select: () => ({ in: async () => ({ data: [...mocks.config].map(([chave, valor]) => ({ chave, valor })), error: null }) }),
          upsert: async (linha: { chave: string; valor: string }) => {
            mocks.upserts.push(linha);
            mocks.config.set(linha.chave, linha.valor);
            return { error: null };
          },
        };
      }
      if (tabela === "cobranca_planos") return { select: () => ({ order: async () => ({ data: [], error: null }) }) };
      throw new Error(`tabela inesperada: ${tabela}`);
    },
    rpc: async () => ({ data: [], error: null }),
  }),
}));

import { invalidarProvedoresProprios } from "@/lib/auth/provedores-proprios";
import { hashDaChave, LINHA_DO_HASH, LINHA_DO_PROVEDOR } from "@/lib/cobranca/consulta-de-assinaturas";
import { GET } from "@/app/api/v1/parceiro/assinaturas/route";

import { definirProvedorDoPacote, desligarConsulta, gerarChaveDaConsulta } from "./consultaDeAssinaturas";

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", factors: [] };

function consultar(chave: string) {
  return GET(
    new NextRequest("https://crm.exemplo.test/api/v1/parceiro/assinaturas", {
      headers: { authorization: `Bearer ${chave}`, "x-forwarded-for": "198.51.100.3" },
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  invalidarProvedoresProprios();
  mocks.config.clear();
  mocks.upserts = [];
  mocks.headers.mockResolvedValue(new Headers({ "x-request-id": "req-teste", "user-agent": "teste" }));
  mocks.getUser.mockResolvedValue({ data: { user: ADMIN } });
  mocks.linhaDoPlatformAdmin.mockReturnValue({ user_id: ADMIN.id, scope: "full", mfa_required: false, revoked_at: null });
  mocks.mfaEmDividaEstrita.mockResolvedValue(false);
  mocks.loadAuthUser.mockResolvedValue({ support: null });
  mocks.moduloLigado.mockResolvedValue(true);
  mocks.listProviders.mockResolvedValue({
    data: { providers: [{ id: "1", provider_type: "oidc", identifier: "custom:pacote", name: "Sistema Parceiro", client_id: "c", enabled: true, issuer: "https://x.test", created_at: "", updated_at: "" }] },
    error: null,
  });
});

describe("Gerar chave", () => {
  it("mostra a chave uma vez (no retorno) e o banco guarda só o SHA-256; a auditoria não leva nem a chave nem o hash", async () => {
    const r = await gerarChaveDaConsulta();
    expect(r.ok).toBe(true);
    const chave = r.ok ? r.chave! : "";
    expect(chave).toMatch(/^csa_[A-Za-z0-9_-]{43}$/);
    expect(chave.startsWith("dsk_")).toBe(false);
    expect(mocks.config.get(LINHA_DO_HASH)).toBe(hashDaChave(chave));
    expect(JSON.stringify(mocks.upserts)).not.toContain(chave);
    expect(mocks.upserts[0]).toMatchObject({ chave: LINHA_DO_HASH, eh_segredo: false, semeado_do_env: false, updated_by: ADMIN.id });
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "platform.consulta_assinaturas_chave_gerada", actorUserId: ADMIN.id }));
    const auditoria = JSON.stringify(mocks.audit.mock.calls);
    expect(auditoria).not.toContain(chave);
    expect(auditoria).not.toContain(hashDaChave(chave));
    expect((await consultar(chave)).status).toBe(200);
  });

  it("gerar de novo invalida a anterior", async () => {
    const primeira = await gerarChaveDaConsulta();
    const segunda = await gerarChaveDaConsulta();
    expect((await consultar(primeira.ok ? primeira.chave! : "")).status).toBe(401);
    expect((await consultar(segunda.ok ? segunda.chave! : "")).status).toBe(200);
  });
});

describe("Desligar", () => {
  it("apaga o hash e a rota passa a responder 401 à mesma chave (e não 404)", async () => {
    const r = await gerarChaveDaConsulta();
    const chave = r.ok ? r.chave! : "";
    expect((await consultar(chave)).status).toBe(200);
    expect(await desligarConsulta()).toMatchObject({ ok: true, estado: "desligada" });
    expect(mocks.config.get(LINHA_DO_HASH)).not.toMatch(/^[0-9a-f]{64}$/);
    expect((await consultar(chave)).status).toBe(401);
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "platform.consulta_assinaturas_desligada" }));
  });
});

describe("Provedor do pacote", () => {
  it("só aceita um custom:* cadastrado no servidor de login", async () => {
    expect(await definirProvedorDoPacote({ provedor: "custom:outro" })).toEqual({ ok: false, erro: "Escolha um provedor da lista." });
    expect(await definirProvedorDoPacote({ provedor: "google" })).toEqual({ ok: false, erro: "Escolha um provedor da lista." });
    expect(mocks.config.has(LINHA_DO_PROVEDOR)).toBe(false);
    expect(await definirProvedorDoPacote({ provedor: "custom:pacote" })).toMatchObject({ ok: true, provedor: "custom:pacote" });
    expect(mocks.config.get(LINHA_DO_PROVEDOR)).toBe("custom:pacote");
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "platform.consulta_assinaturas_provedor_definido", metadata: { provedor: "custom:pacote" } }));
  });
});

describe("portões: nada é gravado por quem não pode", () => {
  const acoes = [() => gerarChaveDaConsulta(), () => desligarConsulta(), () => definirProvedorDoPacote({ provedor: "custom:pacote" })];

  it("quem não é platform admin vai ao 403 da superfície (/admin/forbidden)", async () => {
    mocks.linhaDoPlatformAdmin.mockReturnValue(null);
    for (const acao of acoes) await expect(acao()).rejects.toThrow("NEXT_REDIRECT:/admin/forbidden");
    expect(mocks.upserts).toEqual([]);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("platform admin somente leitura, MFA devido, acompanhamento e cobrança desligada recusam", async () => {
    mocks.linhaDoPlatformAdmin.mockReturnValue({ user_id: ADMIN.id, scope: "read_only", mfa_required: false, revoked_at: null });
    for (const acao of acoes) expect(await acao()).toEqual({ ok: false, erro: "Esta ação exige acesso completo à instalação." });
    mocks.linhaDoPlatformAdmin.mockReturnValue({ user_id: ADMIN.id, scope: "full", mfa_required: false, revoked_at: null });
    mocks.mfaEmDividaEstrita.mockResolvedValue(true);
    for (const acao of acoes) expect(await acao()).toEqual({ ok: false, erro: "Confirme a verificação em duas etapas." });
    mocks.mfaEmDividaEstrita.mockResolvedValue(false);
    mocks.loadAuthUser.mockResolvedValue({ support: { scope: "full" } });
    for (const acao of acoes) expect((await acao()).ok).toBe(false);
    mocks.loadAuthUser.mockResolvedValue({ support: null });
    mocks.moduloLigado.mockResolvedValue(false);
    for (const acao of acoes) expect(await acao()).toEqual({ ok: false, erro: "Ligue a cobrança da instalação antes." });
    expect(mocks.upserts).toEqual([]);
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});
