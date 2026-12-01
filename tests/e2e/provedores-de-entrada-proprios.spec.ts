/**
 * Provedores de entrada próprios (F3) — prova pela TELA, critério 208.
 *
 * A linha do provedor é gravada por SQL em `auth.custom_oauth_providers` (a
 * tabela do GoTrue), porque a criação pela API de admin do GoTrue confere o
 * emissor na rede (https com IP público + descoberta) e um e2e local não tem
 * isso. A conferência do emissor do lado do CRM é simulada pela variável SÓ DE
 * TESTE `PROVEDORES_PROPRIOS_EMISSOR_TESTE=simulado` (`.env.e2e`, aceita só com o
 * app em localhost). Nada sai da máquina: o `/auth/v1/authorize` do GoTrue é
 * interceptado e respondido aqui, depois de lida a URL.
 *
 *  - C1: o botão "Entrar com <nome>" aparece em `/login` com o nome cadastrado;
 *  - C2: não aparece no `/signup` com convite (nem no `/login` que leva a um
 *    convite) — o convite não viaja por provedor próprio (D5);
 *  - C3: o clique leva ao `/authorize` com `provider=custom:<slug>`,
 *    `code_challenge` e a volta em `/auth/callback?provedor=<slug>`;
 *  - C4: o clique único `/auth/entrar/<slug>` leva ao mesmo `/authorize`;
 *  - C5: o dono do servidor vê o provedor e o endereço de volta em
 *    `/admin/entrar-com-outro-sistema`, o formulário recusa emissor `http://`
 *    sem gravar, e "Remover" (com confirmação) tira o botão de `/login`;
 *  - C6: em Perfil › Contas conectadas, uma pessoa comum vê "Conectar <nome>"; com
 *    a ligação manual desligada no GoTrue local, o clique diz que a instalação
 *    não permite (o "Conectar" em si é provado em unitário:
 *    `app/actions/auth/contasConectadas.test.ts`).
 *
 * A lista de provedores fica 60 s na memória do app (`provedores-proprios.ts`):
 * depois do INSERT por SQL a spec RECARREGA `/login` até o botão aparecer, em vez
 * de supor a memória vazia. A remoção do fim é pela TELA (a action invalida a
 * memória), para a spec seguinte não ver o botão.
 *
 * Pré-requisito: `.e2e-creds.json` (scripts/seed-e2e-credentials.ts); o
 * `beforeAll` promove o `e2e-dono` a `platform_admins` (seed-e2e-system-update).
 */
import { execFileSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import * as path from "node:path";

import pg from "pg";
import { createClient } from "@supabase/supabase-js";

import { esperarARevelacaoNasCargas, test, expect, type Page } from "./helpers/test";
import { lerCreds, loginComoDono } from "./helpers/login-admin";
import { afirmarDonoDoServidor } from "./utils/precondicao";
import { credenciaisSupabaseDeTeste } from "../../scripts/lib/env-de-teste";

const EVIDENCIA = path.join(process.cwd(), "evidence", "f3-login-unico");
mkdirSync(EVIDENCIA, { recursive: true });

const SLUG = `e2e-${randomUUID().slice(0, 8)}`;
const IDENTIFICADOR = `custom:${SLUG}`;
const NOME = "Sistema Parceiro E2E";
const EMISSOR = "https://parceiro.exemplo.test/api/auth";

const credenciais = credenciaisSupabaseDeTeste();
const db = createClient(credenciais.url, credenciais.serviceRole, { auth: { persistSession: false } });
const pool = new pg.Pool({ connectionString: process.env.SUPABASE_DB_URL });
const senha = `Local-${randomUUID()}!`;
const pessoa = { id: "", email: `f3-pessoa-${randomUUID().slice(0, 8)}@invariant.test` };
let orgDaPessoa = "";
let creds = lerCreds();

test.describe.configure({ mode: "serial", timeout: 240_000 });

test.beforeAll(async () => {
  // Promove o `e2e-dono` a platform admin (idempotente) — a spec não depende de
  // uma vizinha ter rodado antes, como `email-da-instalacao-pela-tela.spec.ts`.
  execFileSync("npx", ["tsx", "scripts/seed-e2e-system-update.ts"], { stdio: "inherit" });
  creds = lerCreds();
  await afirmarDonoDoServidor(creds.users.dono!.email);
  await pool.query(
    `insert into auth.custom_oauth_providers (provider_type, identifier, name, client_id, client_secret, issuer, scopes)
     values ('oidc', $1, $2, 'cliente-e2e', 'segredo-e2e', $3, '{openid,email,profile}')`,
    [IDENTIFICADOR, NOME, EMISSOR],
  );
  const { data, error } = await db.auth.admin.createUser({ email: pessoa.email, password: senha, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("usuário não criado");
  pessoa.id = data.user.id;
  const org = await db
    .from("organizations")
    .insert({
      slug: `f3-${randomUUID()}`,
      legal_name: "Empresa F3",
      display_name: "Empresa F3",
      onboarded_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (org.error) throw org.error;
  orgDaPessoa = org.data.id as string;
  const vinculo = await db
    .from("user_organizations")
    .insert({ organization_id: orgDaPessoa, user_id: pessoa.id, role: "agent", accepted_at: new Date().toISOString() });
  if (vinculo.error) throw vinculo.error;
});

test.afterAll(async () => {
  // Rede de segurança: se C5 não chegou a remover pela tela, sai por SQL.
  await pool.query("delete from auth.custom_oauth_providers where identifier = $1", [IDENTIFICADOR]);
  await pool.end();
  if (orgDaPessoa) await db.from("organizations").delete().eq("id", orgDaPessoa);
  if (pessoa.id) await db.auth.admin.deleteUser(pessoa.id);
});

/**
 * O mesmo token que o convite real emite (`lib/auth/invite-token.ts`:
 * `<base64url(JSON)>.<base64url(HMAC-SHA256)>`, segredo INVITE_TOKEN_SECRET →
 * INTERNAL_SECRET do `.env.e2e`). Assinado aqui porque o módulo do app importa
 * `@/lib/navigation/interface`, e o carregador do Playwright não resolve o `@/`
 * aninhado (medido: "Cannot find module '@/lib/navigation/interface'").
 */
function conviteAssinado(payload: Record<string, unknown>): string {
  const segredo = process.env.INVITE_TOKEN_SECRET ?? process.env.INTERNAL_SECRET ?? "dev-fallback";
  const corpo = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${corpo}.${createHmac("sha256", segredo).update(corpo).digest("base64url")}`;
}

const botaoDoProvedor = (page: Page) => page.getByTestId(`entrar-com-provedor-${SLUG}`);

/** Recarrega `/login` até a memória de 60 s do app ver a linha nova. */
async function loginComOBotao(page: Page): Promise<void> {
  await expect(async () => {
    await page.goto("/login");
    await expect(botaoDoProvedor(page)).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 75_000, intervals: [3_000] });
}

/** Atende o `/authorize` do GoTrue aqui e devolve a URL que o navegador pediu. */
async function capturarAuthorize(page: Page): Promise<() => URL | null> {
  let pedida: URL | null = null;
  await page.route("**/auth/v1/authorize?**", async (rota) => {
    pedida = new URL(rota.request().url());
    await rota.fulfill({ status: 200, contentType: "text/html", body: "<title>authorize</title><p>authorize interceptado</p>" });
  });
  return () => pedida;
}

function conferirAuthorize(url: URL | null): void {
  expect(url, "o navegador não pediu o /auth/v1/authorize").not.toBeNull();
  expect(url!.pathname).toBe("/auth/v1/authorize");
  expect(url!.searchParams.get("provider")).toBe(IDENTIFICADOR);
  expect(url!.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(url!.searchParams.get("code_challenge_method")).toBe("s256");
  const volta = new URL(url!.searchParams.get("redirect_to")!);
  expect(volta.pathname).toBe("/auth/callback");
  expect(volta.searchParams.get("provedor")).toBe(SLUG);
  expect(volta.searchParams.get("convite")).toBeNull();
}

test("C1 + C3: o botão aparece em /login com o nome cadastrado, e o clique leva ao /authorize com provider=custom:…", async ({ page }) => {
  esperarARevelacaoNasCargas(page);
  await loginComOBotao(page);
  await expect(botaoDoProvedor(page)).toHaveText(`Entrar com ${NOME}`);
  await page.screenshot({ path: path.join(EVIDENCIA, "1-login-com-o-botao.png") });

  const pedida = await capturarAuthorize(page);
  await botaoDoProvedor(page).click();
  await expect(page.getByText("authorize interceptado")).toBeVisible({ timeout: 30_000 });
  conferirAuthorize(pedida());
});

test("C2: o botão NÃO aparece no /signup com convite, nem no /login que leva a um convite", async ({ page }) => {
  esperarARevelacaoNasCargas(page);
  await loginComOBotao(page);

  const token = conviteAssinado({
    invite_id: randomUUID(),
    email: `f3-convidado-${randomUUID().slice(0, 8)}@qa.local`,
    organization_id: orgDaPessoa,
    role: "agent",
    exp: Math.floor(Date.now() / 1000) + 3600,
  });

  await page.goto(`/signup?invite=${encodeURIComponent(token)}`);
  await expect(page.getByRole("button", { name: "Entrar com Google" })).toBeVisible();
  await expect(page.getByTestId("entrar-com-provedores")).toHaveCount(0);
  await page.screenshot({ path: path.join(EVIDENCIA, "2-signup-com-convite-sem-o-botao.png") });

  await page.goto(`/login?next=${encodeURIComponent(`/team/accept-invite/${token}`)}`);
  await expect(page.locator("#email")).toBeVisible();
  await expect(page.getByTestId("entrar-com-provedores")).toHaveCount(0);

  // Sem convite, o /signup segue a mesma regra do Google: os dois juntos.
  await page.goto("/signup");
  const google = await page.getByRole("button", { name: "Entrar com Google" }).count();
  await expect(botaoDoProvedor(page)).toHaveCount(google);
});

test("C4: o clique único /auth/entrar/<slug> responde 307 ao mesmo /authorize (ponte para chegada de fora); slug desconhecido é 404", async ({ page }) => {
  esperarARevelacaoNasCargas(page);
  await loginComOBotao(page);
  // O Playwright não intercepta o destino de um redirect feito pelo SERVIDOR
  // (medido: a navegação chegou ao GoTrue local, que recusou o emissor fictício).
  // Então a resposta da rota é lida sem seguir o redirect, pelo cliente HTTP do
  // próprio contexto do navegador (mesmos cookies).
  const mesmoSite = await page.request.get(`/auth/entrar/${SLUG}`, { maxRedirects: 0 });
  expect(mesmoSite.status()).toBe(307);
  conferirAuthorize(new URL(mesmoSite.headers()["location"]!));

  const deFora = await page.request.get(`/auth/entrar/${SLUG}`, {
    maxRedirects: 0,
    headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" },
  });
  expect(deFora.status()).toBe(200);
  expect(await deFora.text()).toContain(`window.location.replace("/auth/entrar/${SLUG}")`);

  const desconhecido = await page.request.get("/auth/entrar/nao-existe-mesmo", { maxRedirects: 0 });
  expect(desconhecido.status()).toBe(404);
});

test("C6: Perfil › Contas conectadas mostra a conta e o \"Conectar\"; sem ligação manual no GoTrue, a tela diz que não permite", async ({ page }) => {
  esperarARevelacaoNasCargas(page);
  await loginComOBotao(page);
  await page.locator("#email").fill(pessoa.email);
  await page.locator("#password").fill(senha);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL(/\/(app|onboarding)(?:\/|$)/, { timeout: 60_000 });

  await page.goto("/app/settings/profile");
  const secao = page.getByTestId("contas-conectadas");
  await expect(secao).toBeVisible();
  await expect(secao.getByTestId("conta-conectada-email")).toHaveText(/E-mail e senha/);
  // Uma forma de entrar só: não há "Desconectar".
  await expect(secao.getByRole("button", { name: "Desconectar" })).toHaveCount(0);
  const conectar = secao.getByTestId(`conectar-provedor-${SLUG}`);
  await expect(conectar).toHaveText(`Conectar ${NOME}`);
  await secao.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(EVIDENCIA, "3-perfil-contas-conectadas.png") });

  // O GoTrue local não liga a ligação manual: a recusa volta para a tela.
  await conectar.click();
  await expect(page.getByText("A instalação não permite conectar contas.")).toBeVisible({ timeout: 30_000 });
  // O pedido foi gravado antes da ida (e vale só 5 min, uso único).
  const pedidos = await pool.query(
    "select count(*)::int as n from public.pedidos_de_conexao_de_conta where user_id = $1 and provider = $2",
    [pessoa.id, IDENTIFICADOR],
  );
  expect(pedidos.rows[0].n).toBe(1);
});

test("C5: o dono do servidor vê o provedor, o formulário recusa http:// sem gravar, e Remover tira o botão de /login", async ({ page }) => {
  esperarARevelacaoNasCargas(page);
  creds = await loginComoDono(page, creds);
  await page.goto("/admin/entrar-com-outro-sistema");
  await expect(page.getByRole("heading", { name: "Entrar com outro sistema" })).toBeVisible();
  await expect(page.getByTestId("provedor-endereco-de-volta")).toHaveValue(/\/auth\/v1\/callback$/);
  const lista = page.getByTestId("provedores-lista");
  await expect(lista).toContainText(NOME);
  await expect(lista).toContainText(IDENTIFICADOR);
  await page.screenshot({ path: path.join(EVIDENCIA, "4-admin-entrar-com-outro-sistema.png"), fullPage: true });

  // Emissor http:// → recusa no campo, sem chegar ao GoTrue.
  await page.getByTestId("provedor-nome").fill("Outro");
  await page.getByTestId("provedor-identificador").fill(`custom:${SLUG}-b`);
  await page.getByTestId("provedor-emissor").fill("http://parceiro.exemplo.test/api/auth");
  await page.getByTestId("provedor-cliente").fill("c");
  await page.getByTestId("provedor-segredo").fill("s");
  await page.getByTestId("provedor-adicionar").click();
  await expect(page.getByTestId("provedor-erro-emissor")).toBeVisible();
  await expect(page.getByTestId("provedor-segredo")).toHaveValue("");
  const extra = await pool.query("select count(*)::int as n from auth.custom_oauth_providers where identifier = $1", [`custom:${SLUG}-b`]);
  expect(extra.rows[0].n).toBe(0);
  await page.screenshot({ path: path.join(EVIDENCIA, "5-admin-recusa-http.png") });

  // Remover, com confirmação.
  await page.getByTestId(`provedor-remover-${IDENTIFICADOR}`).click();
  await page.getByTestId("provedor-confirmar-remocao").click();
  await expect(page.getByText("Provedor removido.")).toBeVisible({ timeout: 30_000 });
  await expect(lista.or(page.getByText("Nenhum provedor. A tela de entrar mostra só senha e Google."))).not.toContainText(IDENTIFICADOR);

  // A action invalidou a memória: o botão some de /login na hora.
  await page.context().clearCookies();
  await page.goto("/login");
  await expect(page.locator("#email")).toBeVisible();
  await expect(botaoDoProvedor(page)).toHaveCount(0);
});
