/**
 * F4 — CONSULTA DE ASSINATURAS POR OUTRO SISTEMA, pela tela (critérios 222 e 223).
 *
 * C1 (222) o dono do servidor abre Cobrança › Outro sistema, escolhe o provedor do
 *    pacote e clica em "Gerar chave": a chave aparece UMA vez, o banco guarda só o
 *    SHA-256, e a chave abre a rota (200, com a empresa cujo dono tem a identidade
 *    do provedor). Recarregar a página não a mostra de novo.
 * C2 (223) uma empresa SUSPENSA POR COBRANÇA: o admin dela abre
 *    `/app/settings/billing` — o endereço que o outro sistema usa para "Pagar
 *    agora" — e cai no hub de pagamento, com o link da fatura e o "Já paguei". O
 *    retrato da consulta diz `suspensa` com tipo `cobranca` e `ja_pagou`. Que pagar
 *    ali reativa a empresa sozinha é a prova do autor (`cobranca-revendedor.spec.ts`,
 *    passo 8), rodada antes de codar: `evidence/f4-pacote/conferencias/`.
 * C3 (222) "Desligar", com confirmação: a mesma chave passa a receber 401.
 * C4 (222) um administrador de ORGANIZAÇÃO (não do servidor) não alcança a aba:
 *    cai em `/admin/forbidden`.
 *
 * Linhas da instalação (módulo de cobrança, a chave, o provedor) são globais: a
 * spec fotografa e devolve no fim. O provedor de entrada entra por SQL, como no
 * e2e da F3. Evidências em `evidence/f4-pacote/`.
 */
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";

import pg from "pg";

import { test, expect, type APIRequestContext } from "./helpers/test";
import { db, entrar, fotografarChaves, restaurarChaves, senha, type FotoDasChaves } from "./helpers/cobranca";
import { lerCreds, loginComoAdmin, loginComoDono } from "./helpers/login-admin";
import { afirmarDonoDoServidor } from "./utils/precondicao";
import { credenciaisSupabaseDeTeste } from "../../scripts/lib/env-de-teste";

const EVIDENCIA = "evidence/f4-pacote";
const PROVEDOR = "custom:pacote-e2e";
const LINHAS_DA_CONSULTA = ["CONSULTA_ASSINATURAS_CHAVE_SHA256", "CONSULTA_ASSINATURAS_PROVEDOR", "CONSULTA_ASSINATURAS_ULTIMA"];
const LINK_DA_FATURA = "https://sandbox.asaas.com/i/f4-e2e-fatura";

const pool = new pg.Pool({ connectionString: credenciaisSupabaseDeTeste().dbUrl, max: 2 });
const sufixo = randomUUID().slice(0, 8);
const cliente = { id: "", email: `f4-cliente-${sufixo}@invariant.test` };
let org = "";
let plano = "";
let chave = "";
let foto: FotoDasChaves = [];
let fotoDaConsulta: Array<Record<string, unknown>> = [];

test.describe.configure({ mode: "serial", timeout: 240_000 });

test.beforeAll(async () => {
  mkdirSync(EVIDENCIA, { recursive: true });
  execFileSync("npx", ["tsx", "scripts/seed-e2e-system-update.ts"], { stdio: "inherit" });
  await afirmarDonoDoServidor(lerCreds().users.dono!.email);

  foto = await fotografarChaves();
  const antes = await db.from("platform_config").select("*").in("chave", LINHAS_DA_CONSULTA);
  if (antes.error) throw antes.error;
  fotoDaConsulta = antes.data as Array<Record<string, unknown>>;
  await db.from("platform_config").delete().in("chave", LINHAS_DA_CONSULTA);
  const modulo = await db.from("platform_config").upsert(
    { chave: "MODULO_COBRANCA", valor: "ligado", eh_segredo: false, semeado_do_env: false },
    { onConflict: "chave" },
  );
  if (modulo.error) throw modulo.error;

  await pool.query("delete from auth.custom_oauth_providers where identifier = $1", [PROVEDOR]);
  await pool.query(
    `insert into auth.custom_oauth_providers (provider_type, identifier, name, client_id, client_secret, issuer, scopes)
     values ('oidc', $1, 'Sistema Parceiro E2E', 'cliente-e2e', 'segredo-e2e', 'https://parceiro.exemplo.test/api/auth', '{openid,email,profile}')`,
    [PROVEDOR],
  );

  const criado = await db.auth.admin.createUser({ email: cliente.email, password: senha, email_confirm: true });
  if (criado.error || !criado.data.user) throw criado.error ?? new Error("cliente não criado");
  cliente.id = criado.data.user.id;
  const nova = await db
    .from("organizations")
    .insert({ slug: `f4-${sufixo}`, legal_name: "Empresa Pacote F4", display_name: "Empresa Pacote F4", onboarded_at: new Date().toISOString() })
    .select("id")
    .single();
  if (nova.error) throw nova.error;
  org = nova.data.id as string;
  const vinculo = await db
    .from("user_organizations")
    .insert({ organization_id: org, user_id: cliente.id, role: "admin", accepted_at: new Date().toISOString() });
  if (vinculo.error) throw vinculo.error;

  // A identidade do provedor do pacote, como o GoTrue grava na ligação (F3). O
  // usuário já tem a identidade `email`, então a trava da 9510 exige o pedido.
  await pool.query(`insert into public.pedidos_de_conexao_de_conta (user_id, provider) values ($1, $2)`, [cliente.id, PROVEDOR]);
  // As três datas como o GoTrue grava: sem elas ele não lê o usuário de volta e o
  // login por senha cai em "Database error querying schema" (medido nesta spec).
  await pool.query(
    `insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at, last_sign_in_at)
     values ($1, $2, $3::jsonb, $4, now(), now(), now())`,
    [`sujeito-${sufixo}`, cliente.id, JSON.stringify({ sub: `sujeito-${sufixo}` }), PROVEDOR],
  );

  const novoPlano = await db
    .from("cobranca_planos")
    .insert({ nome: `Essencial F4 ${sufixo}`, preco_cents: 9700, intervalo: "mes", trial_dias: 14, max_assentos: 3, max_canais: 1 })
    .select("id")
    .single();
  if (novoPlano.error) throw novoPlano.error;
  plano = novoPlano.data.id as string;
  const assinatura = await db.from("cobranca_assinaturas").insert({
    organization_id: org,
    plano_id: plano,
    estado: "trial",
    trial_ate: new Date(Date.now() + 14 * 86_400_000).toISOString(),
  });
  if (assinatura.error) throw assinatura.error;
});

test.afterAll(async () => {
  await db.from("platform_config").delete().in("chave", LINHAS_DA_CONSULTA);
  if (fotoDaConsulta.length > 0) await db.from("platform_config").insert(fotoDaConsulta);
  await restaurarChaves(foto);
  if (org) {
    await db.from("cobranca_assinaturas").delete().eq("organization_id", org);
    await db.from("organizations").delete().eq("id", org);
  }
  if (plano) await db.from("cobranca_planos").delete().eq("id", plano);
  if (cliente.id) await db.auth.admin.deleteUser(cliente.id);
  await pool.query("delete from auth.custom_oauth_providers where identifier = $1", [PROVEDOR]);
  await pool.end();
});

async function consultar(request: APIRequestContext, comChave: string) {
  return request.get("/api/v1/parceiro/assinaturas?limite=200", { headers: { authorization: `Bearer ${comChave}` } });
}

test("C1 (222) o dono escolhe o provedor e gera a chave: aparece uma vez, o banco guarda só o hash, a rota abre", async ({ page, request }) => {
  await loginComoDono(page, lerCreds());
  await page.goto("/admin/cobranca?aba=outro-sistema");
  const aba = page.getByTestId("consulta-outro-sistema");
  await expect(aba).toBeVisible();
  await expect(page.getByTestId("consulta-situacao")).toHaveText("Nenhuma chave gerada.");

  // Sem chave gerada a rota não existe para ninguém.
  expect((await consultar(request, "csa_qualquer")).status()).toBe(404);

  await page.getByTestId("consulta-provedor").selectOption(PROVEDOR);
  await page.getByTestId("consulta-salvar-provedor").click();
  await expect(page.getByText("Provedor salvo.")).toBeVisible();

  await page.getByTestId("consulta-gerar-chave").click();
  const texto = page.getByTestId("consulta-chave-texto");
  await expect(texto).toBeVisible();
  chave = (await texto.textContent())?.trim() ?? "";
  expect(chave).toMatch(/^csa_[A-Za-z0-9_-]{43}$/);
  await expect(page.getByTestId("consulta-situacao")).toHaveText("Ligada.");
  await page.screenshot({ path: `${EVIDENCIA}/1-chave-gerada-uma-vez.png`, fullPage: true });

  const { rows } = await pool.query<{ chave: string; valor: string }>(
    "select chave, valor from public.platform_config where chave = any($1)",
    [LINHAS_DA_CONSULTA],
  );
  expect(rows.find((r) => r.chave === "CONSULTA_ASSINATURAS_CHAVE_SHA256")?.valor).toBe(createHash("sha256").update(chave).digest("hex"));
  const { rows: vazou } = await pool.query("select count(*)::int as n from public.platform_config where valor like '%' || $1 || '%'", [chave]);
  expect(vazou[0].n).toBe(0);

  const resposta = await consultar(request, chave);
  expect(resposta.status()).toBe(200);
  const corpo = (await resposta.json()) as { data: { empresas: Array<{ id: string; dono: unknown; assinatura: unknown }> }; meta: unknown };
  expect(corpo.data.empresas.find((e) => e.id === org)).toMatchObject({
    dono: { provedor: PROVEDOR, sujeito: `sujeito-${sufixo}` },
    assinatura: { isenta: false, plano_id: plano, estado: "trial", ja_pagou: false },
  });
  expect(JSON.stringify(corpo)).not.toContain(cliente.email);

  // A chave não volta: recarregar mostra a situação, nunca o texto.
  await page.reload();
  await expect(page.getByTestId("consulta-outro-sistema")).toBeVisible();
  await expect(page.getByTestId("consulta-chave-texto")).toHaveCount(0);
  await expect(page.getByTestId("consulta-ultima")).toContainText("Última consulta recebida:");
  await page.screenshot({ path: `${EVIDENCIA}/2-depois-de-recarregar-sem-a-chave.png`, fullPage: true });
});

test("C2 (223) empresa suspensa por cobrança: /app/settings/billing leva ao pagamento, e o retrato diz suspensa/cobrança", async ({ page, request }) => {
  const atraso = await db
    .from("cobranca_assinaturas")
    .update({
      estado: "em_atraso",
      provedor: "asaas",
      modo: "teste",
      provedor_cliente_id: `cus_f4_${sufixo}`,
      vencida_desde: new Date(Date.now() - 10 * 86_400_000).toISOString(),
      link_de_pagamento: LINK_DA_FATURA,
      pago_pela_primeira_vez_em: new Date(Date.now() - 40 * 86_400_000).toISOString(),
    })
    .eq("organization_id", org);
  if (atraso.error) throw atraso.error;
  const suspensa = await db.rpc("fn_suspender_organizacao", { p_org: org, p_kind: "cobranca", p_motivo: "e2e F4: falta de pagamento", p_ator: cliente.id });
  if (suspensa.error) throw suspensa.error;

  await entrar(page, cliente.email);
  await page.goto("/app/settings/billing");
  await page.waitForURL("**/account-suspended");
  const pagar = page.getByRole("link", { name: "Pagar agora" });
  await expect(pagar).toHaveAttribute("href", LINK_DA_FATURA);
  await expect(page.getByRole("button", { name: "Já paguei" })).toBeVisible();
  await page.screenshot({ path: `${EVIDENCIA}/3-suspensa-por-cobranca-chega-ao-pagamento.png`, fullPage: true });

  const resposta = await request.post("/api/v1/parceiro/assinaturas/conferir", {
    headers: { authorization: `Bearer ${chave}` },
    data: { ids: [org, randomUUID()] },
  });
  expect(resposta.status()).toBe(200);
  const { data } = (await resposta.json()) as { data: { empresas: Array<Record<string, unknown>> } };
  expect(data.empresas.find((e) => e.id === org)).toMatchObject({
    operacao: { suspensa: true, tipo_de_suspensao: "cobranca" },
    assinatura: { isenta: false, estado: "em_atraso", ja_pagou: true },
  });
  expect(data.empresas.find((e) => e.id !== org)).toMatchObject({ apagada: true });
});

test("C3 (222) Desligar, com confirmação: a mesma chave passa a receber 401", async ({ page, request }) => {
  await loginComoDono(page, lerCreds());
  await page.goto("/admin/cobranca?aba=outro-sistema");
  await page.getByTestId("consulta-desligar").click();
  await page.getByTestId("consulta-confirmar-desligar").click();
  await expect(page.getByTestId("consulta-situacao")).toHaveText("Desligada: a consulta recusa qualquer chave.");
  await page.screenshot({ path: `${EVIDENCIA}/4-desligada.png`, fullPage: true });
  const resposta = await consultar(request, chave);
  expect(resposta.status()).toBe(401);
  expect(await resposta.json()).toMatchObject({ error: { code: "unauthenticated" } });
});

test("C4 (222) administrador de ORGANIZAÇÃO não alcança a aba: cai no 403 da superfície", async ({ page }) => {
  await loginComoAdmin(page, lerCreds());
  await page.goto("/admin/cobranca?aba=outro-sistema");
  await expect(page).toHaveURL(/\/admin\/forbidden/);
  await expect(page.getByTestId("consulta-outro-sistema")).toHaveCount(0);
  await page.screenshot({ path: `${EVIDENCIA}/5-admin-de-organizacao-recusado.png`, fullPage: true });
});
