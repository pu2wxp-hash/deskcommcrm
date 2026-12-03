/**
 * Critério 249 (enriquecimento das empresas, D11.5 e D12) — pela tela.
 *
 * Empresas mostra:
 *   - a seção "Enriquecimento" com o interruptor (desligado por padrão), a chave
 *     de mapas (só o estado), os tetos, o uso do mês e as filas, e o erro "Places
 *     API (New) não habilitada" dito como o que fazer;
 *   - na ficha da empresa: o site, o link do mapa com a atribuição "Google Maps",
 *     o contato ligado por `contacts.company_id` (sem pessoa) e "Outros contatos
 *     encontrados", com o botão que copia um item para a ficha do contato.
 *
 * Não chama Google, BrasilAPI nem site nenhum: o que o enriquecimento teria
 * achado é gravado por SQL (service role), e a tela é que é provada.
 *
 * Toca linhas da instalação: `platform_config.MODULO_CRM_B2B` (fotografada e
 * devolvida) e `enriquecimento_config` da organização de teste (apagada no fim
 * se não existia). Cria e apaga a própria empresa e o próprio contato.
 *
 *   pnpm e2e:env && pnpm e2e:build
 *   pnpm exec playwright test tests/e2e/empresas-enriquecimento.spec.ts
 */
import { mkdirSync } from "node:fs";

import { createClient } from "@supabase/supabase-js";

import { credenciaisSupabaseDeTeste } from "../../scripts/lib/env-de-teste";
import { esperarARevelacaoNasCargas, test, expect, type Page } from "./helpers/test";
import { lerCreds, loginComoAdmin } from "./helpers/login-admin";

test.describe.configure({ mode: "serial", timeout: 90_000 });

const credenciais = credenciaisSupabaseDeTeste();
const db = createClient(credenciais.url, credenciais.serviceRole, { auth: { persistSession: false } });

const CHAVE_MODULO = "MODULO_CRM_B2B";
const ESPERA = 30_000;
const EVIDENCIA = "evidence/mp1";
const sufixo = Date.now().toString(36).slice(-5);
const EMPRESA = `Loja Enriquecida ${sufixo}`;
const SITE = `https://loja-${sufixo}.example.com/`;
const MAPA = `https://maps.google.com/?cid=${Date.now()}`;
const digitos = Date.now().toString().slice(-8);
const TELEFONE_DA_FICHA = `+55169${digitos}`;
const WHATSAPP_DO_SITE = `+55119${(Number(digitos) + 7).toString().padStart(8, "0")}`;
const FIXO_DO_MAPS = `+551133${digitos.slice(-6)}`;
const CELULAR_DA_RECEITA = `+55219${(Number(digitos) + 3).toString().padStart(8, "0")}`;
const EMAIL_DO_SITE = `contato@loja-${sufixo}.example.com`;
const CONTATO = `Compradora ${sufixo}`;

let page: Page;
let orgId: string;
let empresaId: string;
let contatoId: string;
let moduloAntes: string | null = null;
let configAntes: Record<string, unknown> | null = null;

async function modulo(valor: string) {
  const r = await db
    .from("platform_config")
    .upsert({ chave: CHAVE_MODULO, valor, eh_segredo: false, semeado_do_env: false }, { onConflict: "chave" });
  if (r.error) throw r.error;
}

test.beforeAll(async ({ browser }, testInfo) => {
  mkdirSync(EVIDENCIA, { recursive: true });
  const atual = await db.from("platform_config").select("valor").eq("chave", CHAVE_MODULO).maybeSingle();
  if (atual.error) throw atual.error;
  moduloAntes = (atual.data?.valor as string | null) ?? null;
  await modulo("ligado");

  const org = await db.from("organizations").select("id").eq("slug", "e2e-test-org").single();
  if (org.error ?? !org.data) throw org.error ?? new Error('organização "e2e-test-org" não encontrada');
  orgId = (org.data as { id: string }).id;

  const cfg = await db.from("enriquecimento_config").select("*").eq("organization_id", orgId).maybeSingle();
  if (cfg.error) throw cfg.error;
  configAntes = (cfg.data as Record<string, unknown> | null) ?? null;
  // O estado de uma organização que nunca ligou, com o último erro que o Google
  // devolve quando a chave não tem a Places API (New).
  const semeado = await db.from("enriquecimento_config").upsert(
    {
      organization_id: orgId,
      ligado: false,
      teto_text_search: 4500,
      teto_details: 900,
      maps_ultimo_erro: "api_desativada",
      maps_ultimo_erro_detalhe: "PERMISSION_DENIED",
      maps_ultimo_erro_em: new Date().toISOString(),
    },
    { onConflict: "organization_id" },
  );
  if (semeado.error) throw semeado.error;

  const agora = new Date().toISOString();
  const e = await db
    .from("companies")
    .insert({
      organization_id: orgId,
      legal_name: `${EMPRESA} Ltda`,
      trade_name: EMPRESA,
      website: SITE,
      maps_url: MAPA,
      place_id: `ChIJ-e2e-${sufixo}`,
      maps_estado: "ok",
      maps_consultado_em: agora,
      site_consultado_em: agora,
      enrichment_status: "completed",
      contatos_extras: [
        { tipo: "celular", valor: CELULAR_DA_RECEITA, origem: "receita", encontrado_em: agora },
        { tipo: "fixo", valor: FIXO_DO_MAPS, origem: "maps", encontrado_em: agora },
        { tipo: "whatsapp", valor: WHATSAPP_DO_SITE, origem: "site", encontrado_em: agora },
        { tipo: "email", valor: EMAIL_DO_SITE, origem: "site", encontrado_em: agora },
      ],
    })
    .select("id")
    .single();
  if (e.error) throw e.error;
  empresaId = e.data.id as string;

  // O contato como o Bling e a importação o criam: ligado por company_id, sem pessoa.
  const c = await db
    .from("contacts")
    .insert({ organization_id: orgId, phone_number: TELEFONE_DA_FICHA, display_name: CONTATO, company_id: empresaId })
    .select("id")
    .single();
  if (c.error) throw c.error;
  contatoId = c.data.id as string;

  page = await browser.newPage({
    baseURL: testInfo.project.use.baseURL,
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  esperarARevelacaoNasCargas(page);
  await loginComoAdmin(page, lerCreds());
});

test.afterAll(async () => {
  await page?.close();
  if (contatoId) {
    await db.from("contact_phones").delete().eq("contact_id", contatoId);
    await db.from("contacts").delete().eq("id", contatoId);
  }
  if (empresaId) await db.from("companies").delete().eq("id", empresaId);
  if (configAntes) await db.from("enriquecimento_config").upsert(configAntes, { onConflict: "organization_id" });
  else if (orgId) await db.from("enriquecimento_config").delete().eq("organization_id", orgId);
  if (moduloAntes === null) await db.from("platform_config").delete().eq("chave", CHAVE_MODULO);
  else await modulo(moduloAntes);
});

test("Empresas › Enriquecimento: interruptor, chave, tetos, uso, filas e o erro do Google em frase", async () => {
  await page.goto("/app/companies");
  const secao = page.locator('[aria-label="Enriquecimento"]');
  await expect(secao).toBeVisible({ timeout: ESPERA });

  const interruptor = page.getByRole("switch", { name: "Google Maps e site" });
  await expect(interruptor).toHaveAttribute("aria-checked", "false");
  await expect(secao.getByText("Chave de mapas", { exact: true })).toBeVisible();
  await expect(secao.getByText(/Places API \(New\) não está habilitada/)).toBeVisible();
  await expect(secao.getByText(/^Buscas \(Text Search Pro\)/)).toBeVisible();
  await expect(secao.getByText("Filas", { exact: true })).toBeVisible();
  await expect(secao.getByText("Maps e site só andam com o interruptor ligado.")).toBeVisible();
  await expect(page.getByLabel("Teto mensal de buscas")).toHaveValue("4500");
  await expect(page.getByLabel("Teto mensal de detalhes")).toHaveValue("900");
  await page.screenshot({ path: `${EVIDENCIA}/249-1-enriquecimento-desligado.png`, fullPage: true });

  await interruptor.click();
  await expect(interruptor).toHaveAttribute("aria-checked", "true", { timeout: ESPERA });
  await expect(secao.getByText("Maps e site só andam com o interruptor ligado.")).toHaveCount(0);
  const ligado = await db.from("enriquecimento_config").select("ligado").eq("organization_id", orgId).single();
  expect(ligado.data?.ligado).toBe(true);

  await page.getByLabel("Teto mensal de buscas").fill("1200");
  await page.getByRole("button", { name: "Salvar tetos" }).click();
  await expect(secao.getByRole("status")).toHaveText("Salvo.", { timeout: ESPERA });
  const tetos = await db.from("enriquecimento_config").select("teto_text_search, teto_details").eq("organization_id", orgId).single();
  expect(tetos.data).toEqual({ teto_text_search: 1200, teto_details: 900 });
  await page.screenshot({ path: `${EVIDENCIA}/249-2-enriquecimento-ligado-e-tetos.png`, fullPage: true });
});

test("ficha da empresa: site, mapa com atribuição, contato por company_id e copiar para a ficha", async () => {
  await page.goto(`/app/companies/${empresaId}`);
  await expect(page.getByRole("heading", { name: EMPRESA })).toBeVisible({ timeout: ESPERA });

  await expect(page.getByRole("link", { name: SITE })).toHaveAttribute("href", SITE);
  const mapa = page.getByRole("link", { name: /Ver no mapa/ });
  await expect(mapa).toHaveAttribute("href", MAPA);
  await expect(mapa).toContainText("Google Maps");

  const ligados = page.locator('[aria-label="Contatos ligados à empresa"]');
  await expect(ligados.getByRole("link", { name: CONTATO })).toBeVisible();
  await expect(ligados.getByText(TELEFONE_DA_FICHA)).toBeVisible();

  const encontrados = page.locator('[aria-label="Outros contatos encontrados"]');
  for (const valor of [CELULAR_DA_RECEITA, FIXO_DO_MAPS, WHATSAPP_DO_SITE, EMAIL_DO_SITE]) {
    await expect(encontrados.getByText(valor)).toBeVisible();
  }
  await expect(encontrados.getByRole("cell", { name: "Receita Federal" })).toBeVisible();
  await expect(encontrados.getByRole("cell", { name: "Google Maps", exact: true })).toBeVisible();
  await page.screenshot({ path: `${EVIDENCIA}/249-3-ficha-da-empresa.png`, fullPage: true });

  // A ficha já tem telefone: o WhatsApp do site entra nos outros telefones dela.
  await encontrados.getByRole("button", { name: `Copiar para a ficha: ${WHATSAPP_DO_SITE}` }).click();
  await expect(encontrados.getByRole("status")).toHaveText("Copiado: entrou nos outros telefones da ficha.", { timeout: ESPERA });
  const extras = await db.from("contact_phones").select("phone_number, origem, rotulo").eq("contact_id", contatoId);
  expect(extras.data).toEqual([{ phone_number: WHATSAPP_DO_SITE, origem: "enriquecimento", rotulo: "WhatsApp do site" }]);

  // A ficha não tem e-mail: o do site vira o e-mail dela.
  await encontrados.getByRole("button", { name: `Copiar para a ficha: ${EMAIL_DO_SITE}` }).click();
  await expect(encontrados.getByRole("status")).toHaveText("Copiado: virou o e-mail da ficha.", { timeout: ESPERA });
  const ficha = await db.from("contacts").select("phone_number, email").eq("id", contatoId).single();
  expect(ficha.data).toEqual({ phone_number: TELEFONE_DA_FICHA, email: EMAIL_DO_SITE });
  await expect(ligados.getByText(EMAIL_DO_SITE)).toBeVisible({ timeout: ESPERA });
  await page.screenshot({ path: `${EVIDENCIA}/249-4-copiado-para-a-ficha.png`, fullPage: true });
});

test("o site é editável na ficha da empresa", async () => {
  const novo = `https://novo-${sufixo}.example.com/`;
  await page.goto(`/app/companies/${empresaId}`);
  await page.getByRole("button", { name: "Editar empresa" }).click();
  const dialogo = page.getByRole("dialog");
  await dialogo.getByLabel("Site").fill(novo);
  await dialogo.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByRole("link", { name: novo })).toBeVisible({ timeout: ESPERA });
  const e = await db.from("companies").select("website").eq("id", empresaId).single();
  expect(e.data?.website).toBe(novo);
  await page.screenshot({ path: `${EVIDENCIA}/249-5-site-editado.png`, fullPage: true });
});
