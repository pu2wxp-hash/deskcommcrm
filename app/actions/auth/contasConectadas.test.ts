import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * F3 critério 208 (parte unitária) e §5.7 — Perfil › Contas conectadas.
 *
 * "Conectar" grava o pedido de conexão (D4.2) pela SESSÃO e chama a ligação
 * manual do GoTrue (`linkIdentity`) com o provedor; "Desconectar" só com outra
 * forma de entrar.
 */
const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  insert: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
  linkIdentity: vi.fn(),
  unlinkIdentity: vi.fn(),
  loadAuthUser: vi.fn(),
  mfaEmDivida: vi.fn(),
  provedorProprio: vi.fn(),
  emissorDePe: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-request-id": "req-1", "user-agent": "teste" }) }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.exemplo.test" } }));
vi.mock("@/lib/audit", () => ({ audit: mocks.audit }));
vi.mock("@/lib/auth/server", () => ({ loadAuthUser: mocks.loadAuthUser, mfaEmDivida: mocks.mfaEmDivida }));
vi.mock("@/lib/auth/provedores-proprios", () => ({
  PREFIXO_DO_PROVEDOR: "custom:",
  provedorProprio: mocks.provedorProprio,
  emissorDePe: mocks.emissorDePe,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClientDeLigacaoDeConta: async () => ({
    auth: { getUser: mocks.getUser, linkIdentity: mocks.linkIdentity, unlinkIdentity: mocks.unlinkIdentity },
    from: mocks.from,
    rpc: mocks.rpc,
  }),
}));

import { conectarProvedor, desconectarIdentidade } from "./contasConectadas";

const SPY = { slug: "spy", nome: "Sistema Parceiro", emissor: "https://spy.test/api/auth", descoberta: "x" };
const ID_EMAIL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ID_SPY = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function usuario(identities: { identity_id: string; provider: string }[]) {
  return { id: "u1", identities };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: usuario([{ identity_id: ID_EMAIL, provider: "email" }]) } });
  mocks.loadAuthUser.mockResolvedValue({ is_platform_admin: false, support: null });
  mocks.mfaEmDivida.mockResolvedValue(false);
  mocks.rpc.mockResolvedValue({ data: false, error: null });
  mocks.provedorProprio.mockImplementation(async (slug: string) => (slug === "spy" ? SPY : null));
  mocks.emissorDePe.mockResolvedValue(true);
  mocks.insert.mockResolvedValue({ error: null });
  mocks.from.mockReturnValue({ insert: mocks.insert });
  mocks.linkIdentity.mockResolvedValue({ data: { url: "https://crm.exemplo.test/auth/v1/user/identities/authorize?x=1" }, error: null });
  mocks.unlinkIdentity.mockResolvedValue({ error: null });
});

describe("Conectar <nome>", () => {
  it("grava o pedido (esta pessoa, este provedor) pela sessão E chama linkIdentity com o provedor", async () => {
    const r = await conectarProvedor({ slug: "spy" });
    expect(r).toEqual({ ok: true, url: "https://crm.exemplo.test/auth/v1/user/identities/authorize?x=1" });
    expect(mocks.from).toHaveBeenCalledWith("pedidos_de_conexao_de_conta");
    expect(mocks.insert).toHaveBeenCalledWith({ user_id: "u1", provider: "custom:spy" });
    expect(mocks.linkIdentity).toHaveBeenCalledWith({
      provider: "custom:spy",
      options: {
        redirectTo: "https://crm.exemplo.test/auth/callback?next=%2Fapp%2Fsettings%2Fprofile&provedor=spy",
        scopes: "openid email profile",
      },
    });
    // O pedido vem ANTES da ida: a volta encontra o pedido para consumir.
    expect(mocks.insert.mock.invocationCallOrder[0]).toBeLessThan(mocks.linkIdentity.mock.invocationCallOrder[0]!);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "auth.conexao_de_conta_pedida", actorUserId: "u1", metadata: { provider: "custom:spy" } }),
    );
  });

  it("ligação manual desligada no GoTrue → `manual_linking_disabled` (a tela diz que a instalação não permite)", async () => {
    mocks.linkIdentity.mockResolvedValue({ data: { url: null }, error: Object.assign(new Error("Manual linking is disabled"), { code: "manual_linking_disabled" }) });
    expect(await conectarProvedor({ slug: "spy" })).toEqual({ ok: false, erro: "manual_linking_disabled" });
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  const recusas: [string, () => void, string][] = [
    ["sem sessão", () => mocks.getUser.mockResolvedValue({ data: { user: null } }), "sem_sessao"],
    ["admin da plataforma (fn_is_platform_admin no banco)", () => mocks.rpc.mockResolvedValue({ data: true, error: null }), "admin_da_plataforma"],
    ["leitura de admin da plataforma que falha (falha fechada)", () => mocks.rpc.mockResolvedValue({ data: null, error: new Error("x") }), "admin_da_plataforma"],
    ["em acompanhamento administrativo", () => mocks.loadAuthUser.mockResolvedValue({ is_platform_admin: false, support: { scope: "x" } }), "suporte"],
    ["com segundo fator ainda não provado nesta sessão", () => mocks.mfaEmDivida.mockResolvedValue(true), "mfa_required"],
    ["provedor fora da lista", () => mocks.provedorProprio.mockResolvedValue(null), "provedor_desconhecido"],
    [
      "já conectado",
      () =>
        mocks.getUser.mockResolvedValue({
          data: { user: usuario([{ identity_id: ID_EMAIL, provider: "email" }, { identity_id: ID_SPY, provider: "custom:spy" }]) },
        }),
      "ja_conectado",
    ],
    ["emissor fora do ar", () => mocks.emissorDePe.mockResolvedValue(false), "provedor_indisponivel"],
  ];
  for (const [nome, montar, erro] of recusas) {
    it(`recusa ${nome}, sem gravar pedido nem chamar linkIdentity`, async () => {
      montar();
      expect(await conectarProvedor({ slug: "spy" })).toEqual({ ok: false, erro });
      expect(mocks.insert).not.toHaveBeenCalled();
      expect(mocks.linkIdentity).not.toHaveBeenCalled();
    });
  }
});

describe("Desconectar", () => {
  it("com outra forma de entrar: desliga a identidade e audita", async () => {
    const identidades = [
      { identity_id: ID_EMAIL, provider: "email" },
      { identity_id: ID_SPY, provider: "custom:spy" },
    ];
    mocks.getUser.mockResolvedValue({ data: { user: usuario(identidades) } });
    expect(await desconectarIdentidade({ identidadeId: ID_SPY })).toEqual({ ok: true });
    expect(mocks.unlinkIdentity).toHaveBeenCalledWith(identidades[1]);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "auth.conta_desconectada", metadata: { provider: "custom:spy" } }),
    );
  });

  it("a única forma de entrar não sai", async () => {
    expect(await desconectarIdentidade({ identidadeId: ID_EMAIL })).toEqual({ ok: false, erro: "unica_forma" });
    expect(mocks.unlinkIdentity).not.toHaveBeenCalled();
  });

  it("identidade que não é desta conta → recusa", async () => {
    expect(await desconectarIdentidade({ identidadeId: ID_SPY })).toEqual({ ok: false, erro: "identidade_desconhecida" });
  });
});
