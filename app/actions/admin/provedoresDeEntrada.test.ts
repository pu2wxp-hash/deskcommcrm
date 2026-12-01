import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * F3 critério 204 — a action de admin de `/admin/entrar-com-outro-sistema`.
 *
 * O portão roda DE VERDADE (`escritaDeAdminOuRecusa` → `requirePlatformAdmin`),
 * como no teste dos atalhos externos: só o cliente do Supabase, o `redirect` do
 * Next, a auditoria e o logger são simulados.
 */
const SEGREDO = "segredo-que-nunca-pode-vazar-9f8e7d";

const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  headers: vi.fn(),
  loadAuthUser: vi.fn(),
  mfaEmDividaEstrita: vi.fn(),
  getUser: vi.fn(),
  linhaDoPlatformAdmin: vi.fn(),
  createProvider: vi.fn(),
  deleteProvider: vi.fn(),
  listProviders: vi.fn(),
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("next/navigation", () => ({
  redirect: (destino: string) => {
    throw Object.assign(new Error(`NEXT_REDIRECT:${destino}`), { digest: `NEXT_REDIRECT;${destino}` });
  },
}));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));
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
    auth: {
      admin: {
        customProviders: {
          createProvider: mocks.createProvider,
          deleteProvider: mocks.deleteProvider,
          listProviders: mocks.listProviders,
        },
      },
    },
  }),
}));

import { invalidarProvedoresProprios, provedoresProprios } from "@/lib/auth/provedores-proprios";

import { adicionarProvedorDeEntrada, removerProvedorDeEntrada } from "./provedoresDeEntrada";

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", factors: [] };
const VALIDO = {
  nome: "Sistema Parceiro",
  identificador: "custom:parceiro",
  emissor: "https://parceiro.exemplo.test/api/auth",
  clienteId: "cliente-123",
  segredo: SEGREDO,
};

function linha(identifier = "custom:parceiro") {
  return {
    id: "p1",
    provider_type: "oidc",
    identifier,
    name: "Sistema Parceiro",
    client_id: "cliente-123",
    enabled: true,
    issuer: "https://parceiro.exemplo.test/api/auth",
    created_at: "",
    updated_at: "",
  };
}

/** Nada do segredo em nenhuma saída observável: retorno, auditoria e log. */
function semSegredoEm(...saidas: unknown[]) {
  const tudo = JSON.stringify([
    ...saidas,
    mocks.audit.mock.calls,
    mocks.logger.warn.mock.calls,
    mocks.logger.info.mock.calls,
    mocks.logger.error.mock.calls,
  ]);
  expect(tudo).not.toContain(SEGREDO);
}

function semEscrita() {
  expect(mocks.createProvider).not.toHaveBeenCalled();
  expect(mocks.deleteProvider).not.toHaveBeenCalled();
  expect(mocks.audit).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  invalidarProvedoresProprios();
  mocks.headers.mockResolvedValue(new Headers({ "x-request-id": "req-teste", "user-agent": "teste" }));
  mocks.getUser.mockResolvedValue({ data: { user: ADMIN } });
  mocks.linhaDoPlatformAdmin.mockReturnValue({ user_id: ADMIN.id, scope: "full", mfa_required: false, revoked_at: null });
  mocks.mfaEmDividaEstrita.mockResolvedValue(false);
  mocks.loadAuthUser.mockResolvedValue({ support: null });
  mocks.createProvider.mockResolvedValue({ data: linha(), error: null });
  mocks.deleteProvider.mockResolvedValue({ data: null, error: null });
  mocks.listProviders.mockResolvedValue({ data: { providers: [linha()] }, error: null });
});

describe("portões: quem não é platform admin com escrita não grava nada", () => {
  it("quem não é platform admin (admin de empresa, operador) é mandado ao 403 da superfície (/admin/forbidden)", async () => {
    mocks.linhaDoPlatformAdmin.mockReturnValue(null);
    await expect(adicionarProvedorDeEntrada(VALIDO)).rejects.toThrow("NEXT_REDIRECT:/admin/forbidden");
    await expect(removerProvedorDeEntrada({ identificador: "custom:parceiro" })).rejects.toThrow(
      "NEXT_REDIRECT:/admin/forbidden",
    );
    semEscrita();
  });

  it("platform admin somente leitura recebe recusa, sem gravar", async () => {
    mocks.linhaDoPlatformAdmin.mockReturnValue({ user_id: ADMIN.id, scope: "read_only", mfa_required: false, revoked_at: null });
    const r = await adicionarProvedorDeEntrada(VALIDO);
    expect(r).toEqual({ ok: false, erro: "Esta ação exige acesso completo à instalação." });
    semEscrita();
  });

  it("durante o acompanhamento administrativo (suporte) recusa, sem gravar", async () => {
    mocks.loadAuthUser.mockResolvedValue({ support: { scope: "full" } });
    const r = await adicionarProvedorDeEntrada(VALIDO);
    expect(r.ok).toBe(false);
    semEscrita();
  });
});

describe("Zod: o que o formulário recusa, antes de falar com o GoTrue", () => {
  const casos: [string, Partial<typeof VALIDO>, string][] = [
    ["emissor http", { emissor: "http://parceiro.exemplo.test/api/auth" }, "emissor"],
    ["IP literal", { emissor: "https://203.0.113.10/api/auth" }, "emissor"],
    ["IPv6 literal", { emissor: "https://[2001:db8::1]/api/auth" }, "emissor"],
    ["localhost", { emissor: "https://localhost/api/auth" }, "emissor"],
    ["10.x", { emissor: "https://10.0.0.5/api/auth" }, "emissor"],
    ["host sem ponto", { emissor: "https://parceiro/api/auth" }, "emissor"],
    ["rede interna por nome", { emissor: "https://sso.intranet/api/auth" }, "emissor"],
    ["usuário e senha na URL", { emissor: "https://a:b@parceiro.exemplo.test/api/auth" }, "emissor"],
    ["identificador sem custom:", { identificador: "parceiro" }, "identificador"],
    ["identificador com maiúscula", { identificador: "custom:Parceiro" }, "identificador"],
    ["identificador curto", { identificador: "custom:p" }, "identificador"],
    ["identificador com _", { identificador: "custom:par_ceiro" }, "identificador"],
  ];
  for (const [nome, troca, campo] of casos) {
    it(`recusa ${nome}`, async () => {
      const r = await adicionarProvedorDeEntrada({ ...VALIDO, ...troca });
      expect(r.ok).toBe(false);
      expect("erros" in r && r.erros[campo]).toBeTruthy();
      semEscrita();
      semSegredoEm(r);
      // A recusa não repete o que foi enviado.
      expect(JSON.stringify(r)).not.toContain(String(Object.values(troca)[0]));
    });
  }
});

describe("cadastro", () => {
  it("cria no GoTrue com escopos fixos e PKCE, audita sem segredo e devolve a lista relida", async () => {
    const r = await adicionarProvedorDeEntrada(VALIDO);
    expect(mocks.createProvider).toHaveBeenCalledWith({
      provider_type: "oidc",
      identifier: "custom:parceiro",
      name: "Sistema Parceiro",
      client_id: "cliente-123",
      client_secret: SEGREDO,
      issuer: "https://parceiro.exemplo.test/api/auth",
      scopes: ["openid", "email", "profile"],
      pkce_enabled: true,
      enabled: true,
    });
    expect(r).toEqual({
      ok: true,
      provedores: [{ identificador: "custom:parceiro", nome: "Sistema Parceiro", emissor: "https://parceiro.exemplo.test/api/auth" }],
    });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "platform.provedor_entrada_criado",
        actorUserId: ADMIN.id,
        actingAsPlatformAdmin: true,
        metadata: { identificador: "custom:parceiro", nome: "Sistema Parceiro", emissor_host: "parceiro.exemplo.test" },
      }),
    );
    semSegredoEm(r);
  });

  it("recusa do GoTrue (descoberta falhou): frase fixa, log só com status e código — sem segredo nem a URL", async () => {
    mocks.createProvider.mockResolvedValue({
      data: null,
      error: Object.assign(new Error(`OIDC discovery from "https://parceiro.exemplo.test/x" failed (${SEGREDO})`), {
        status: 400,
        code: "validation_failed",
      }),
    });
    const r = await adicionarProvedorDeEntrada(VALIDO);
    expect(r).toEqual({
      ok: false,
      erro: "O servidor de login não aceitou o provedor. Confira o endereço do outro sistema (ele precisa responder a descoberta OpenID), o id e o segredo.",
    });
    expect(mocks.logger.warn).toHaveBeenCalledWith("provedores_proprios.criacao_recusada", { status: 400, codigo: "validation_failed" });
    expect(mocks.audit).not.toHaveBeenCalled();
    semSegredoEm(r);
    expect(JSON.stringify([r, mocks.logger.warn.mock.calls])).not.toContain("parceiro.exemplo.test/x");
  });

  it("identificador repetido: recusa no campo", async () => {
    mocks.createProvider.mockResolvedValue({ data: null, error: Object.assign(new Error("exists"), { status: 400, code: "conflict" }) });
    const r = await adicionarProvedorDeEntrada(VALIDO);
    expect(r).toEqual({ ok: false, erros: { identificador: "Já existe um provedor com este identificador." } });
  });

  it("invalida a memória da tela de entrar: o botão novo aparece sem esperar 60 s", async () => {
    mocks.listProviders.mockResolvedValueOnce({ data: { providers: [] }, error: null });
    expect(await provedoresProprios()).toEqual([]);
    await adicionarProvedorDeEntrada(VALIDO);
    expect(await provedoresProprios()).toEqual([{ slug: "parceiro", nome: "Sistema Parceiro" }]);
  });
});

describe("remoção", () => {
  it("remove pelo identificador, audita e invalida a memória", async () => {
    expect(await provedoresProprios()).toHaveLength(1);
    mocks.listProviders.mockResolvedValue({ data: { providers: [] }, error: null });
    const r = await removerProvedorDeEntrada({ identificador: "custom:parceiro" });
    expect(mocks.deleteProvider).toHaveBeenCalledWith("custom:parceiro");
    expect(r).toEqual({ ok: true, provedores: [] });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "platform.provedor_entrada_removido", metadata: { identificador: "custom:parceiro" } }),
    );
    expect(await provedoresProprios()).toEqual([]);
  });

  it("identificador inválido não chega ao GoTrue", async () => {
    const r = await removerProvedorDeEntrada({ identificador: "../admin" });
    expect(r).toEqual({ ok: false, erro: "Provedor inválido." });
    semEscrita();
  });
});
