import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * F3 critério 205 — `GET /auth/entrar/[slug]`, o clique único.
 *
 * O que roda DE VERDADE: a lista (`provedores-proprios`, com o cliente de admin
 * simulado), a conferência do emissor (com `fetch` simulado), a regra da ponte e
 * o `signInWithOAuth` do auth-js — o cliente `Lax` real, com o jar de cookies do
 * Next simulado. É assim que o caso "emissor de pé" prova a URL do `/authorize`
 * com `provider=custom:<slug>` e `code_challenge` que o GoTrue vai receber.
 */
const mocks = vi.hoisted(() => ({
  listProviders: vi.fn(),
  getUser: vi.fn(),
  rateLimit: vi.fn(),
  jar: new Map<string, { value: string; options?: Record<string, unknown> }>(),
}));

vi.mock("@/lib/env", () => ({
  env: {
    NEXT_PUBLIC_APP_URL: "https://crm.exemplo.test",
    NEXT_PUBLIC_SUPABASE_URL: "https://crm.exemplo.test",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-de-teste",
    SUPABASE_SERVER_URL: "",
    PROVEDORES_PROPRIOS_EMISSOR_TESTE: "",
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [...mocks.jar].map(([name, c]) => ({ name, value: c.value })),
    set: (name: string, value: string, options?: Record<string, unknown>) => mocks.jar.set(name, { value, options }),
  }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ auth: { admin: { customProviders: { listProviders: mocks.listProviders } } } }),
}));
vi.mock("@/lib/supabase/server", async (original) => ({
  ...(await original<typeof import("@/lib/supabase/server")>()),
  createClient: async () => ({ auth: { getUser: mocks.getUser } }),
}));
vi.mock("@/lib/ai/dispatcher/rate-limit", () => ({ checkRateLimit: mocks.rateLimit }));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: vi.fn(async () => ({ nome: "Central de Teste" })) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { invalidarProvedoresProprios } from "@/lib/auth/provedores-proprios";

import { GET } from "./route";

const EMISSOR = "https://spy.exemplo.test/api/auth";

function requisicao(slug: string, qs = "", site: string | null = "same-origin") {
  const headers = new Headers({ "sec-fetch-mode": "navigate", "x-forwarded-for": "198.51.100.7" });
  if (site) headers.set("sec-fetch-site", site);
  return GET(new NextRequest(`https://crm.exemplo.test/auth/entrar/${slug}${qs}`, { headers }), {
    params: Promise.resolve({ slug }),
  });
}

function emissor(dePe: boolean) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      dePe ? new Response(JSON.stringify({ issuer: EMISSOR }), { status: 200 }) : Promise.reject(new Error("ECONNREFUSED")),
    ),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  mocks.jar.clear();
  invalidarProvedoresProprios();
  mocks.rateLimit.mockResolvedValue({ allowed: true });
  mocks.getUser.mockResolvedValue({ data: { user: null } });
  mocks.listProviders.mockResolvedValue({
    data: {
      providers: [
        { id: "1", provider_type: "oidc", identifier: "custom:spy", name: "Sistema Parceiro", client_id: "c", enabled: true, issuer: EMISSOR, created_at: "", updated_at: "" },
      ],
    },
    error: null,
  });
  emissor(true);
});

describe("GET /auth/entrar/[slug]", () => {
  it("slug fora da lista → 404, sem perguntar pela sessão", async () => {
    const res = await requisicao("outro");
    expect(res.status).toBe(404);
    expect(mocks.getUser).not.toHaveBeenCalled();
  });

  it("slug com formato inválido → 404", async () => {
    expect((await requisicao("X_mal")).status).toBe(404);
  });

  it("acima do teto por IP → 429 com Retry-After", async () => {
    mocks.rateLimit.mockResolvedValue({ allowed: false });
    const res = await requisicao("spy");
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(mocks.rateLimit).toHaveBeenCalledWith("auth-entrar:198.51.100.7", 30, 60);
  });

  for (const site of ["cross-site", "none"]) {
    it(`chegada de outro site (Sec-Fetch-Site: ${site}) → a PONTE, sem perguntar pela sessão`, async () => {
      const res = await requisicao("spy", "?next=%2Fapp%2Finbox", site);
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
      const html = await res.text();
      expect(html).toContain('window.location.replace("/auth/entrar/spy?next=%2Fapp%2Finbox")');
      expect(mocks.getUser).not.toHaveBeenCalled();
    });
  }

  it("mesmo site com sessão → vai ao `next` (safeNext)", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    const res = await requisicao("spy", "?next=%2Fapp%2Finbox");
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://crm.exemplo.test/app/inbox");
  });

  it("com sessão, `next=https://mal.test` vira /app", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    const res = await requisicao("spy", "?next=https%3A%2F%2Fmal.test");
    expect(res.headers.get("location")).toBe("https://crm.exemplo.test/app");
  });

  it("sem sessão e emissor fora do ar → /login?error=provedor_indisponivel", async () => {
    emissor(false);
    const res = await requisicao("spy");
    expect(res.headers.get("location")).toBe("https://crm.exemplo.test/login?error=provedor_indisponivel&provedor=spy");
    expect(mocks.jar.size).toBe(0);
  });

  it("sem sessão e emissor de pé → redireciona ao /auth/v1/authorize com provider=custom:<slug> e code_challenge", async () => {
    const res = await requisicao("spy", "?next=%2Fapp%2Finbox");
    expect([302, 307]).toContain(res.status);
    const destino = new URL(res.headers.get("location")!);
    expect(destino.origin + destino.pathname).toBe("https://crm.exemplo.test/auth/v1/authorize");
    expect(destino.searchParams.get("provider")).toBe("custom:spy");
    expect(destino.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(destino.searchParams.get("code_challenge_method")).toBe("s256");
    expect(destino.searchParams.get("scopes")).toBe("openid email profile");
    const volta = new URL(destino.searchParams.get("redirect_to")!);
    expect(volta.origin + volta.pathname).toBe("https://crm.exemplo.test/auth/callback");
    expect(volta.searchParams.get("provedor")).toBe("spy");
    expect(volta.searchParams.get("next")).toBe("/app/inbox");
    expect(volta.searchParams.get("convite")).toBeNull();
    // O verificador de PKCE foi gravado, em cookie `Lax` (a volta é de outro site).
    const verificador = [...mocks.jar].find(([nome]) => nome.endsWith("-code-verifier"));
    expect(verificador?.[1].options?.sameSite).toBe("lax");
  });
});
