import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * F3 critério 203 — a leitura dos provedores de entrada próprios.
 *
 * Só o cliente de admin do Supabase, o `env` e o `logger` são simulados; a
 * memória, o prazo e o filtro rodam de verdade.
 */
const mocks = vi.hoisted(() => ({
  listProviders: vi.fn(),
  warn: vi.fn(),
  env: { NEXT_PUBLIC_APP_URL: "https://crm.exemplo.test", PROVEDORES_PROPRIOS_EMISSOR_TESTE: "" } as Record<string, string>,
}));

vi.mock("@/lib/env", () => ({ env: mocks.env }));
vi.mock("@/lib/logger", () => ({ logger: { warn: mocks.warn, info: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ auth: { admin: { customProviders: { listProviders: mocks.listProviders } } } }),
}));

import {
  emissorDePe,
  invalidarProvedoresProprios,
  provedoresProprios,
  provedorProprio,
  slugDoIdentificador,
} from "./provedores-proprios";

function provedor(extra: Record<string, unknown>) {
  return {
    id: "x",
    provider_type: "oidc",
    identifier: "custom:spy",
    name: "Sistema Parceiro",
    client_id: "cliente-1",
    enabled: true,
    issuer: "https://spy.exemplo.test/api/auth",
    created_at: "",
    updated_at: "",
    ...extra,
  };
}

function lista(...providers: unknown[]) {
  return { data: { providers }, error: null };
}

beforeEach(() => {
  vi.clearAllMocks();
  invalidarProvedoresProprios();
  mocks.env.NEXT_PUBLIC_APP_URL = "https://crm.exemplo.test";
  mocks.env.PROVEDORES_PROPRIOS_EMISSOR_TESTE = "";
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("provedoresProprios — o que a tela vê", () => {
  it("devolve SÓ { slug, nome } dos ligados (sem emissor, client_id ou qualquer outro campo)", async () => {
    mocks.listProviders.mockResolvedValue(
      lista(
        provedor({}),
        provedor({ identifier: "custom:desligado", name: "Desligado", enabled: false }),
        provedor({ identifier: "custom:oauth", provider_type: "oauth2" }),
        provedor({ identifier: "custom:X_invalido", name: "Inválido" }),
        provedor({ identifier: "google", name: "Não é próprio" }),
      ),
    );
    const vistos = await provedoresProprios();
    expect(vistos).toEqual([{ slug: "spy", nome: "Sistema Parceiro" }]);
    expect(Object.keys(vistos[0]!)).toEqual(["slug", "nome"]);
    expect(mocks.listProviders).toHaveBeenCalledWith({ type: "oidc" });
  });

  it("o emissor fica no servidor: só `provedorProprio` o devolve", async () => {
    mocks.listProviders.mockResolvedValue(lista(provedor({})));
    expect(await provedorProprio("spy")).toMatchObject({
      slug: "spy",
      emissor: "https://spy.exemplo.test/api/auth",
      descoberta: "https://spy.exemplo.test/api/auth/.well-known/openid-configuration",
    });
    expect(await provedorProprio("outro")).toBeNull();
    expect(await provedorProprio("../x")).toBeNull();
  });

  it("falha do GoTrue → [] e log, sem lançar", async () => {
    mocks.listProviders.mockResolvedValue({ data: { providers: [] }, error: new Error("boom") });
    expect(await provedoresProprios()).toEqual([]);
    expect(mocks.warn).toHaveBeenCalledWith("provedores_proprios.leitura_falhou", expect.objectContaining({ erro: "boom" }));
  });

  it("exceção do cliente → [] e log, sem lançar", async () => {
    mocks.listProviders.mockRejectedValue(new Error("rede caiu"));
    expect(await provedoresProprios()).toEqual([]);
    expect(mocks.warn).toHaveBeenCalledTimes(1);
  });

  it("prazo de 3 s vencido → [] e log", async () => {
    vi.useFakeTimers();
    mocks.listProviders.mockReturnValue(new Promise(() => {}));
    const leitura = provedoresProprios();
    await vi.advanceTimersByTimeAsync(3_001);
    expect(await leitura).toEqual([]);
    expect(mocks.warn).toHaveBeenCalledWith(
      "provedores_proprios.leitura_falhou",
      expect.objectContaining({ erro: expect.stringContaining("prazo") }),
    );
  });

  it("a falha NÃO fica em memória: a próxima leitura tenta de novo", async () => {
    mocks.listProviders.mockRejectedValueOnce(new Error("rede caiu")).mockResolvedValueOnce(lista(provedor({})));
    expect(await provedoresProprios()).toEqual([]);
    expect(await provedoresProprios()).toEqual([{ slug: "spy", nome: "Sistema Parceiro" }]);
    expect(mocks.listProviders).toHaveBeenCalledTimes(2);
  });

  it("memória de 60 s: a segunda leitura não vai ao GoTrue; depois de 60 s vai", async () => {
    vi.useFakeTimers();
    mocks.listProviders.mockResolvedValue(lista(provedor({})));
    await provedoresProprios();
    await provedoresProprios();
    expect(mocks.listProviders).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_001);
    await provedoresProprios();
    expect(mocks.listProviders).toHaveBeenCalledTimes(2);
  });

  it("a memória é invalidada (é o que as actions de /admin chamam)", async () => {
    mocks.listProviders.mockResolvedValueOnce(lista(provedor({}))).mockResolvedValueOnce(lista());
    expect(await provedoresProprios()).toHaveLength(1);
    invalidarProvedoresProprios();
    expect(await provedoresProprios()).toEqual([]);
    expect(mocks.listProviders).toHaveBeenCalledTimes(2);
  });

  it("slugDoIdentificador aceita só `custom:` + 2–40 de [a-z0-9-]", () => {
    expect(slugDoIdentificador("custom:spy")).toBe("spy");
    expect(slugDoIdentificador("custom:a")).toBeNull();
    expect(slugDoIdentificador(`custom:${"a".repeat(41)}`)).toBeNull();
    expect(slugDoIdentificador("custom:Spy")).toBeNull();
    expect(slugDoIdentificador("spy")).toBeNull();
  });
});

describe("emissorDePe — a conferência antes de mandar a pessoa para fora", () => {
  const PROVEDOR = {
    slug: "spy",
    nome: "Sistema Parceiro",
    emissor: "https://spy.exemplo.test/api/auth",
    descoberta: "https://spy.exemplo.test/api/auth/.well-known/openid-configuration",
  };

  it("descoberta com o emissor exato → de pé, e o ok fica 30 s", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ issuer: PROVEDOR.emissor }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await emissorDePe(PROVEDOR)).toBe(true);
    expect(await emissorDePe(PROVEDOR)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe(PROVEDOR.descoberta);
  });

  it("descoberta fora do ar, 5xx ou emissor diferente → fora do ar, e a falha não fica em memória", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("ECONNREFUSED"))
      .mockResolvedValueOnce(new Response("x", { status: 502 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ issuer: "https://outro.test" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await emissorDePe(PROVEDOR)).toBe(false);
    expect(await emissorDePe(PROVEDOR)).toBe(false);
    expect(await emissorDePe(PROVEDOR)).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("variável de teste `simulado` vale SÓ com o app em loopback", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("sem rede"));
    vi.stubGlobal("fetch", fetchMock);
    mocks.env.PROVEDORES_PROPRIOS_EMISSOR_TESTE = "simulado";

    mocks.env.NEXT_PUBLIC_APP_URL = "https://crm.exemplo.test";
    expect(await emissorDePe(PROVEDOR)).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    mocks.env.NEXT_PUBLIC_APP_URL = "http://localhost:3001";
    expect(await emissorDePe(PROVEDOR)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
