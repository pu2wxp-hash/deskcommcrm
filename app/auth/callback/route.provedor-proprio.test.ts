import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { audit } from "@/lib/audit";
import { decidirConviteDoSignup } from "@/lib/auth/convite-no-signup";
import { ensureTenantForUser, vinculoAtivo } from "@/lib/auth/provision";
import { modoDeCadastro } from "@/lib/auth/politica-de-cadastro";
import { provedorProprio } from "@/lib/auth/provedores-proprios";
import { createClient } from "@/lib/supabase/server";

/**
 * F3 critério 207 — `/auth/callback` generalizado para PROVEDORES DE ENTRADA
 * PRÓPRIOS (`?provedor=<slug>`), com `exchangeCodeForSession` simulado.
 *
 * A cadeia é a mesma do Google (`route.test.ts` prende essa); este arquivo prende
 * o que muda quando a volta é de um provedor próprio: as mensagens da D4.4, de
 * `bad_oauth_state` e de cancelamento, a auditoria com o provedor real, o
 * convite que não viaja (D5), e o `provedor` fora da lista virando texto genérico.
 */

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/auth/dispositivo-confiavel", () => ({ reconhecerDispositivoConfiavel: vi.fn(async () => false) }));
vi.mock("@/lib/auth/aplicar-convite", () => ({ aplicarConvite: vi.fn() }));
vi.mock("@/lib/auth/convite-no-signup", () => ({ decidirConviteDoSignup: vi.fn() }));
vi.mock("@/lib/auth/provision", () => ({
  ensureTenantForUser: vi.fn(async () => ({ provisioned: true })),
  vinculoAtivo: vi.fn(async () => null),
}));
vi.mock("@/lib/auth/politica-de-cadastro", () => ({ modoDeCadastro: vi.fn(async () => "aberto") }));
vi.mock("@/lib/auth/vinculo-revogado", () => ({ acessoFoiRevogado: vi.fn(async () => false) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/branding/saida", () => ({ marcaDaSaida: vi.fn(async () => ({ nome: "Central de Teste" })) }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "http://localhost:3000" } }));
vi.mock("@/lib/auth/provedores-proprios", () => ({ provedorProprio: vi.fn() }));

const USUARIO = { id: "11111111-1111-4111-8111-111111111111", email: "pessoa@example.com" };
const SPY = { slug: "spy", nome: "Sistema Parceiro", emissor: "https://spy.test/api/auth", descoberta: "x" };

function comSupabase(opcoes: { user?: unknown; erro?: string; fatores?: { id: string; status: string }[] } = {}) {
  const exchangeCodeForSession = vi.fn(async () =>
    opcoes.erro
      ? { data: null, error: { message: opcoes.erro } }
      : { data: { user: opcoes.user ?? USUARIO, session: { access_token: "at" } }, error: null },
  );
  vi.mocked(createClient).mockResolvedValue({
    auth: { exchangeCodeForSession, mfa: { listFactors: vi.fn(async () => ({ data: { totp: opcoes.fatores ?? [] } })) } },
  } as unknown as Awaited<ReturnType<typeof createClient>>);
  return exchangeCodeForSession;
}

async function chamar(qs: string) {
  const { GET } = await import("./route");
  return GET(new NextRequest(`http://localhost:3000/auth/callback?${qs}`));
}

async function destino(res: Response): Promise<string> {
  const location = res.headers.get("location");
  if (location) {
    const url = new URL(location);
    return url.pathname + url.search;
  }
  const script = (await res.clone().text()).match(/<script>(.*?)<\/script>/)![1]!;
  return JSON.parse(script.replace(/^window\.location\.replace\(/, "").replace(/\);$/, "")) as string;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(provedorProprio).mockImplementation(async (slug) => (slug === "spy" ? SPY : null));
  vi.mocked(decidirConviteDoSignup).mockReturnValue({ tipo: "provisionar" });
  vi.mocked(vinculoAtivo).mockResolvedValue(null);
  vi.mocked(modoDeCadastro).mockResolvedValue("aberto");
});

describe("/auth/callback com provedor próprio — as recusas que voltam do GoTrue", () => {
  it("`server_error` (a trava D4.1 recusou) → a mensagem da D4.4, com o provedor, sem trocar code nem auditar", async () => {
    const troca = comSupabase();
    const res = await chamar("provedor=spy&error=server_error&error_code=unexpected_failure&error_description=Error+creating+identity");
    expect(await destino(res)).toBe("/login?error=provedor_recusou&provedor=spy");
    expect(troca).not.toHaveBeenCalled();
    expect(vi.mocked(audit)).not.toHaveBeenCalled();
  });

  it("`bad_oauth_state` → \"Volte ao sistema e clique de novo\"", async () => {
    comSupabase();
    const res = await chamar("provedor=spy&error=invalid_request&error_code=bad_oauth_state");
    expect(await destino(res)).toBe("/login?error=volte_e_clique&provedor=spy");
  });

  it("`access_denied` → \"Entrada cancelada\"", async () => {
    comSupabase();
    const res = await chamar("provedor=spy&error=access_denied");
    expect(await destino(res)).toBe("/login?error=entrada_cancelada&provedor=spy");
  });

  it("`provedor` fora da lista → o texto genérico (sem o parâmetro de volta)", async () => {
    comSupabase();
    expect(await destino(await chamar("provedor=forjado&error=server_error"))).toBe("/login?error=provedor_recusou");
    expect(vi.mocked(provedorProprio)).toHaveBeenCalledWith("forjado");
  });

  it("o Google continua com as mensagens dele (sem `provedor`)", async () => {
    comSupabase();
    expect(await destino(await chamar("error=server_error"))).toBe("/login?error=entrada_com_google_cancelada");
  });
});

describe("/auth/callback com provedor próprio — a mesma cadeia do Google", () => {
  it("troca que falha → `auth.oauth_signin_failed` com o provedor (o código do Google fica para o Google)", async () => {
    comSupabase({ erro: "invalid grant" });
    const res = await chamar("provedor=spy&code=abc");
    expect(await destino(res)).toBe("/login?error=entrada_com_provedor&provedor=spy");
    expect(vi.mocked(audit)).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.oauth_signin_failed",
        metadata: expect.objectContaining({ provider: "custom:spy", motivo: "troca_do_code_falhou" }),
      }),
    );
  });

  it("quem já tem vínculo entra → `auth.login_success` com o provedor real, pela ponte", async () => {
    comSupabase();
    vi.mocked(vinculoAtivo).mockResolvedValue("org-1");
    const res = await chamar("provedor=spy&code=abc&next=%2Fapp%2Finbox");
    expect(res.headers.get("location")).toBeNull();
    expect(await destino(res)).toBe("/app/inbox");
    expect(vi.mocked(audit)).toHaveBeenCalledWith(
      expect.objectContaining({ action: "auth.login_success", actorUserId: USUARIO.id, metadata: { provider: "custom:spy" } }),
    );
  });

  it("usuário com TOTP verificado → `/login/mfa` (D8: o segundo fator continua valendo)", async () => {
    comSupabase({ fatores: [{ id: "f1", status: "verified" }] });
    vi.mocked(vinculoAtivo).mockResolvedValue("org-1");
    const res = await chamar("provedor=spy&code=abc");
    expect(await destino(res)).toBe("/login/mfa?factor=f1&next=%2Fapp");
    expect(vi.mocked(audit)).not.toHaveBeenCalledWith(expect.objectContaining({ action: "auth.login_success" }));
  });

  it("política `mfa_required`: sem fator, a volta entrega à MESMA porta de todo login (a ponte para /app), onde o portão do layout cobra o cadastro", async () => {
    // A política (`organizations.settings.security.mfa_required`) não é decidida
    // no callback de NENHUM provedor: quem a cumpre é o layout de `/app`
    // (`lib/auth/server.ts` → `lib/auth/politica-mfa.ts`), que lê a sessão. O que
    // este caso prova é que o provedor próprio não ganha porta lateral: a sessão
    // aal1 cai no mesmo `/app` pela ponte, sem nenhum desvio que pule o layout.
    comSupabase();
    vi.mocked(vinculoAtivo).mockResolvedValue("org-1");
    const res = await chamar("provedor=spy&code=abc");
    expect(res.status).toBe(200);
    expect(await destino(res)).toBe("/app");
  });

  it("modo `so_convite`, conta nova sem convite → recusado, sem provisionar, com o provedor na auditoria", async () => {
    comSupabase();
    vi.mocked(modoDeCadastro).mockResolvedValue("so_convite");
    const res = await chamar("provedor=spy&code=abc");
    expect(await destino(res)).toBe("/login?error=cadastro_por_convite");
    expect(vi.mocked(ensureTenantForUser)).not.toHaveBeenCalled();
    expect(vi.mocked(audit)).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "auth.signup_provision_recusado",
        metadata: { motivo: "somente_convite", provider: "custom:spy" },
      }),
    );
  });

  it("D5: convite forjado na URL de um provedor próprio é IGNORADO", async () => {
    comSupabase();
    await chamar("provedor=spy&code=abc&convite=tok-forjado");
    expect(vi.mocked(decidirConviteDoSignup)).toHaveBeenCalledWith(USUARIO, null);
  });

  it("modo aberto, conta nova → provisiona e entra no onboarding, auditando o provedor", async () => {
    comSupabase();
    const res = await chamar("provedor=spy&code=abc");
    expect(await destino(res)).toBe("/onboarding/welcome");
    expect(vi.mocked(audit)).toHaveBeenCalledWith(
      expect.objectContaining({ action: "auth.signup_confirmed", metadata: { provider: "custom:spy" } }),
    );
  });

  it("`provedor` fora da lista na cadeia de sucesso → auditoria com `custom` genérico, nunca o texto recebido", async () => {
    comSupabase();
    vi.mocked(vinculoAtivo).mockResolvedValue("org-1");
    await chamar("provedor=forjado&code=abc");
    expect(vi.mocked(audit)).toHaveBeenCalledWith(
      expect.objectContaining({ action: "auth.login_success", metadata: { provider: "custom" } }),
    );
    expect(JSON.stringify(vi.mocked(audit).mock.calls)).not.toContain("forjado");
  });
});
