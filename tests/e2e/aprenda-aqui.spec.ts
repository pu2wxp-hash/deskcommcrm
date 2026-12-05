/**
 * O botão "Aprenda aqui" e o painel de aulas (spec F6, E1) — pela tela.
 *
 * Aceites que esta spec mede (§14 da spec F6):
 *   1. nas telas da lista, o botão vem DEPOIS da descrição (ou do `<h1>`), com
 *      "N aulas" = aulas do módulo, e abre o módulo certo; numa página de
 *      detalhe (`/app/contacts/<id>`) não aparece;
 *   2. um `agent` vê o botão numa tela que a interface DELE esconde do menu, e
 *      o aviso de permissão nas aulas fotografadas como `admin`;
 *   5. 320 e 390 px: o botão cabe sem rolagem lateral e o painel ocupa a tela;
 *      capturas a 1440 e 390 px de Conexões, Funis e Inbox (`evidence/`);
 *   7. espanhol: o aviso de tradução acima do texto em português;
 *   8. Esc fecha e devolve o foco; foco preso; um painel por vez; "Próxima
 *      aula" e o último sem ela; carregando, erro com "Tentar de novo", 0 aulas;
 *      401 vira o aviso de sessão; `prefers-reduced-motion` sem movimento.
 *
 * Os estados de carregando, erro, 0 aulas e 401 são forçados interceptando
 * `GET /api/v1/ajuda/licoes` no navegador — o servidor real responde o resto.
 *
 * Toca linhas compartilhadas e devolve as duas no fim: a preferência de idioma
 * do `e2e-admin` (`user_metadata.locale`) e a interface do vínculo do
 * `e2e-agent` (`user_organizations.interface_settings`).
 *
 *   pnpm e2e:env && pnpm e2e:build
 *   pnpm exec playwright test tests/e2e/aprenda-aqui.spec.ts
 */
import { mkdirSync } from "node:fs";

import { createClient } from "@supabase/supabase-js";

import { AULAS_POR_TELA } from "../../lib/ajuda/aulas-por-tela.gerado";
import { credenciaisSupabaseDeTeste } from "../../scripts/lib/env-de-teste";
import { lerCreds, loginComoAdmin, type CredsE2E } from "./helpers/login-admin";
import { esperarARevelacaoNasCargas, expect, test, type Page } from "./helpers/test";

test.describe.configure({ mode: "serial", timeout: 120_000 });

const credenciais = credenciaisSupabaseDeTeste();
const db = createClient(credenciais.url, credenciais.serviceRole, {
  auth: { persistSession: false },
});
// O `.e2e-creds.json` traz o `id` de cada usuário (outras specs o leem); o tipo
// do helper só declara o e-mail.
const creds = lerCreds() as CredsE2E & { users: Record<string, { id: string; email: string }> };
const EVIDENCIA = "evidence/f6-aprenda-aqui";
const ESPERA = 30_000;
const LICOES = "**/api/v1/ajuda/licoes?*";

/** Aceite 1: as telas da lista e o título do módulo que o painel mostra. */
const TELAS: ReadonlyArray<{ rota: string; modulo: RegExp }> = [
  { rota: "/app/kanban", modulo: /^Funis/ },
  { rota: "/app/contacts", modulo: /^Contatos/ },
  { rota: "/app/connections", modulo: /^Conexões/ },
  { rota: "/app/ai/agents", modulo: /^Agentes/ },
  { rota: "/app/ai/knowledge/sources", modulo: /./ },
  { rota: "/app/ai/providers", modulo: /./ },
  { rota: "/app/settings/tenant/pipelines", modulo: /./ },
  { rota: "/app/team", modulo: /^Equipe/ },
  { rota: "/app/agenda", modulo: /^Agenda/ },
  { rota: "/app/tasks", modulo: /./ }, // botão no TarefasClient (arquivo local)
];

const botao = (page: Page) => page.getByTestId("aprenda-aqui");
const painel = (page: Page) => page.getByRole("dialog");

function rotulo(n: number): string {
  return n === 1 ? "1 aula" : `${n} aulas`;
}

async function abrir(page: Page, rota: string): Promise<void> {
  await page.goto(rota);
  await expect(botao(page), `${rota}: sem o botão`).toBeVisible({ timeout: ESPERA });
}

/**
 * O botão vem depois do `<h1>` da tela e, havendo descrição logo abaixo do
 * título, depois dela também. Mede a ORDEM NO DOCUMENTO, não a presença.
 */
async function ordemNoCabecalho(
  page: Page,
): Promise<{ depoisDoTitulo: boolean; depoisDaDescricao: boolean | null; titulos: string }> {
  // O botão é buscado AQUI DENTRO, e não pelo locator: um re-render pode
  // trocar o nó entre o locator achar e o `evaluate` rodar, e para um nó já
  // desconectado `compareDocumentPosition` devolve uma ordem arbitrária (medido:
  // 1 reprovação em 3 rodadas em Conexões, com um único <h1>).
  return page.evaluate(() => {
    const b = document.querySelector('[data-testid="aprenda-aqui"]');
    if (!b) return { depoisDoTitulo: false, depoisDaDescricao: null, titulos: "sem botão" };
    const segue = (a: Node, z: Node) =>
      Boolean(a.compareDocumentPosition(z) & Node.DOCUMENT_POSITION_FOLLOWING);
    // O título da tela é o primeiro <h1> VISÍVEL: o documento pode ter outro
    // <h1> oculto mais acima (o primeiro run pegou esse e reprovou à toa).
    const h1 = [...document.querySelectorAll("h1")].find((h) => {
      const r = h.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(h).visibility !== "hidden";
    });
    const titulos = [...document.querySelectorAll("h1")]
      .map(
        (h) =>
          `${JSON.stringify(h.textContent?.trim())}${h === h1 ? "*" : ""}${segue(h, b) ? "<" : ">"}`,
      )
      .join(" ");
    if (!h1) return { depoisDoTitulo: false, depoisDaDescricao: null, titulos };
    const irmao = h1.nextElementSibling;
    const descricao = irmao && irmao.tagName === "P" ? irmao : null;
    return {
      depoisDoTitulo: segue(h1, b),
      depoisDaDescricao: descricao ? segue(descricao, b) : null,
      titulos,
    };
  });
}

async function capturar(page: Page, nome: string): Promise<void> {
  await page.waitForTimeout(350); // a entrada do painel dura 200 ms
  await page.screenshot({ path: `${EVIDENCIA}/${nome}.png` });
}

let page: Page;
let localeAntes: unknown = null;
let interfaceDoAgenteAntes: unknown = null;
let orgId: string;

test.beforeAll(async ({ browser }) => {
  mkdirSync(EVIDENCIA, { recursive: true });
  const org = await db.from("organizations").select("id").eq("slug", "e2e-test-org").single();
  if (org.error ?? !org.data)
    throw org.error ?? new Error('organização "e2e-test-org" não encontrada');
  orgId = (org.data as { id: string }).id;

  const admin = await db.auth.admin.getUserById(creds.users.admin!.id);
  localeAntes = admin.data.user?.user_metadata?.locale ?? null;
  const vinculo = await db
    .from("user_organizations")
    .select("interface_settings")
    .eq("organization_id", orgId)
    .eq("user_id", creds.users.agent!.id)
    .single();
  if (vinculo.error) throw vinculo.error;
  interfaceDoAgenteAntes = (vinculo.data as { interface_settings: unknown }).interface_settings;

  page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    locale: "pt-BR",
  });
  esperarARevelacaoNasCargas(page);
  await loginComoAdmin(page, creds);
});

test.afterAll(async () => {
  await page?.close();
  const admin = await db.auth.admin.getUserById(creds.users.admin!.id);
  await db.auth.admin.updateUserById(creds.users.admin!.id, {
    user_metadata: { ...(admin.data.user?.user_metadata ?? {}), locale: localeAntes },
  });
  await db
    .from("user_organizations")
    .update({ interface_settings: interfaceDoAgenteAntes })
    .eq("organization_id", orgId)
    .eq("user_id", creds.users.agent!.id);
});

test("aceite 1: o botão vem depois da descrição, conta as aulas e abre o módulo certo", async () => {
  for (const { rota, modulo } of TELAS) {
    await abrir(page, rota);
    const n = AULAS_POR_TELA[rota]!;
    await expect(botao(page), rota).toHaveText(new RegExp(`Aprenda aqui\\s*${rotulo(n)}$`));
    const ordem = await ordemNoCabecalho(page);
    expect(
      ordem.depoisDoTitulo,
      `${rota}: o botão não vem depois do título (${ordem.titulos})`,
    ).toBe(true);
    if (ordem.depoisDaDescricao !== null)
      expect(ordem.depoisDaDescricao, `${rota}: antes da descrição`).toBe(true);

    await botao(page).click();
    await expect(painel(page).getByRole("heading", { level: 2 }), rota).toHaveText(modulo, {
      timeout: ESPERA,
    });
    await expect(page.getByTestId("aprenda-aqui-aula"), rota).toHaveCount(n);
    await page.keyboard.press("Escape");
    await expect(painel(page)).toHaveCount(0);
  }
});

test("aceite 1: página de detalhe não tem botão; tela sem módulo também não", async () => {
  let contato = await db
    .from("contacts")
    .select("id")
    .eq("organization_id", orgId)
    .limit(1)
    .maybeSingle();
  if (!contato.data) {
    const criado = await db
      .from("contacts")
      .insert({
        organization_id: orgId,
        display_name: `Aprenda ${Date.now()}`,
        phone_number: `+55119${Date.now().toString().slice(-8)}`,
      })
      .select("id")
      .single();
    if (criado.error) throw criado.error;
    contato = criado;
  }
  await page.goto(`/app/contacts/${(contato.data as { id: string }).id}`);
  await expect(page.locator("h1, h2").first()).toBeVisible({ timeout: ESPERA });
  await expect(botao(page)).toHaveCount(0);

  await page.goto("/app/settings");
  await expect(page.locator("h1").first()).toBeVisible({ timeout: ESPERA });
  await expect(botao(page)).toHaveCount(0);
});

test("aceite 8: painel em Conexões — foco, teclado, aula aberta, Próxima e Esc", async () => {
  await abrir(page, "/app/connections");
  const n = AULAS_POR_TELA["/app/connections"]!;
  await capturar(page, "conexoes-1440-fechado");

  await botao(page).click();
  const dialogo = painel(page);
  await expect(dialogo).toHaveAttribute("aria-modal", "true");
  const titulo = dialogo.getByRole("heading", { level: 2 });
  await expect(titulo).toHaveText(`Conexões · ${n} aulas`, { timeout: ESPERA });
  await expect(titulo).toBeFocused();
  await expect(
    dialogo.locator("a[href]"),
    "o painel não tem link: a pessoa já está na tela",
  ).toHaveCount(0);
  const largura = await dialogo.evaluate((el) => el.getBoundingClientRect().width);
  expect(largura).toBe(460);
  await capturar(page, "conexoes-1440-lista");

  // Foco preso: 3 voltas inteiras de Tab não saem do painel.
  const focaveis = await dialogo.locator("button").count();
  for (let i = 0; i < focaveis * 3; i++) {
    await page.keyboard.press("Tab");
    expect(await dialogo.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }

  // Um painel por vez: o clique "por trás" do véu não abre outro.
  await botao(page).evaluate((b) => (b as HTMLButtonElement).click());
  await expect(page.getByTestId("aprenda-aqui-painel")).toHaveCount(1);

  await page.getByTestId("aprenda-aqui-aula").first().click();
  await expect(dialogo.getByText(`Aula 1 de ${n}`, { exact: true })).toBeVisible();
  await expect(titulo).toHaveText("Conexões");
  const barra = dialogo.getByRole("progressbar");
  const proporcao = await barra.evaluate((el) => {
    const cheio = el.firstElementChild as HTMLElement;
    return cheio.getBoundingClientRect().width / el.getBoundingClientRect().width;
  });
  expect(proporcao).toBeCloseTo(1 / n, 1);
  await expect(dialogo.locator("a[href]")).toHaveCount(0);
  await capturar(page, "conexoes-1440-aula");

  for (let i = 2; i <= n; i++) {
    await dialogo.getByRole("button", { name: /^Próxima aula:/ }).click();
    await expect(dialogo.getByText(`Aula ${i} de ${n}`, { exact: true })).toBeVisible();
  }
  await expect(
    dialogo.getByRole("button", { name: /^Próxima aula:/ }),
    "a última aula não tem Próxima",
  ).toHaveCount(0);

  await dialogo.getByRole("button", { name: /Todas as aulas desta tela/ }).click();
  await expect(page.getByTestId("aprenda-aqui-aula")).toHaveCount(n);

  await page.keyboard.press("Escape");
  await expect(painel(page)).toHaveCount(0);
  await expect(botao(page)).toBeFocused();
});

test("aceite 8: carregando, erro com Tentar de novo, 0 aulas e sessão expirada", async () => {
  // Carregando: a resposta segura 1,5 s; os 3 esqueletos aparecem.
  await page.route(LICOES, async (rota) => {
    await new Promise((r) => setTimeout(r, 1500));
    await rota.continue();
  });
  await abrir(page, "/app/kanban");
  await botao(page).click();
  await expect(page.getByTestId("aprenda-aqui-esqueleto")).toHaveCount(3);
  await expect(painel(page).getByRole("heading", { level: 2 })).toBeVisible();
  await expect(page.getByTestId("aprenda-aqui-aula")).toHaveCount(AULAS_POR_TELA["/app/kanban"]!, {
    timeout: ESPERA,
  });
  await page.unroute(LICOES);

  // Erro, e "Tentar de novo" com o servidor de volta.
  await page.route(LICOES, (rota) =>
    rota.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "internal_error", message: "x" } }),
    }),
  );
  await abrir(page, "/app/contacts");
  await botao(page).click();
  await expect(painel(page).getByText("Não foi possível abrir as aulas agora.")).toBeVisible({
    timeout: ESPERA,
  });
  await page.unroute(LICOES);
  await painel(page).getByRole("button", { name: "Tentar de novo" }).click();
  await expect(page.getByTestId("aprenda-aqui-aula")).toHaveCount(
    AULAS_POR_TELA["/app/contacts"]!,
    { timeout: ESPERA },
  );

  // 0 aulas.
  await page.route(LICOES, (rota) =>
    rota.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ data: { modulo: null } }),
    }),
  );
  await abrir(page, "/app/team");
  await botao(page).click();
  await expect(painel(page).getByText("Ainda não há aulas para esta tela.")).toBeVisible({
    timeout: ESPERA,
  });
  await page.unroute(LICOES);

  // 401: o painel entrega ao `showApiError` do produto e fecha. O corpo é o
  // que o `proxy.ts` devolve de verdade (`unauthenticated`). Divergência
  // declarada no PR: a spec fala no aviso "Sessão expirada", mas o toast
  // compartilhado só usa esse texto para `auth_required`, código que nenhuma
  // rota emite — para `unauthenticated` ele mostra a mensagem da rota.
  await page.route(LICOES, (rota) =>
    rota.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "unauthenticated", message: "Authentication required" },
      }),
    }),
  );
  await abrir(page, "/app/agenda");
  await botao(page).click();
  await expect(page.getByText("Authentication required")).toBeVisible({ timeout: ESPERA });
  await expect(painel(page)).toHaveCount(0);
  await page.unroute(LICOES);
});

test("aceite 8: com prefers-reduced-motion o painel não se move", async () => {
  // A suíte roda com `reducedMotion: "reduce"` (playwright.config.ts). Primeiro
  // o controle: sem preferência, o painel desliza em 200 ms.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await abrir(page, "/app/connections");
  await botao(page).click();
  const caixa = painel(page);
  await expect(caixa).toBeVisible();
  expect(await caixa.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe("0.2s");
  await page.keyboard.press("Escape");

  // Com movimento reduzido o painel nasce no lugar: nenhuma animação roda
  // nele, e a duração é a do bloco global de `app/globals.css` (0.01ms, com
  // !important por cima do `transition-none` do componente).
  await page.emulateMedia({ reducedMotion: "reduce" });
  await abrir(page, "/app/connections");
  await botao(page).click();
  const medida = await painel(page).evaluate((el) => ({
    duracao: parseFloat(getComputedStyle(el).transitionDuration),
    animacoes: el.getAnimations().length,
  }));
  expect(medida.duracao).toBeLessThanOrEqual(0.00001);
  expect(medida.animacoes).toBe(0);
  await page.keyboard.press("Escape");
});

test("capturas a 1440 px: Funis e Inbox (fechado, lista, aula)", async () => {
  for (const [rota, nome] of [
    ["/app/kanban", "kanban"],
    ["/app/inbox", "inbox"],
  ] as const) {
    await abrir(page, rota);
    await capturar(page, `${nome}-1440-fechado`);
    await botao(page).click();
    await expect(page.getByTestId("aprenda-aqui-aula").first()).toBeVisible({ timeout: ESPERA });
    await capturar(page, `${nome}-1440-lista`);
    await page.getByTestId("aprenda-aqui-aula").first().click();
    await capturar(page, `${nome}-1440-aula`);
    await page.keyboard.press("Escape");
  }
  // Inbox: o botão tem a largura da coluna e 44 px de altura (molde de 04/12).
  await abrir(page, "/app/inbox");
  const medida = await botao(page).evaluate((b) => {
    const coluna = b.parentElement!.parentElement!.getBoundingClientRect();
    const r = b.getBoundingClientRect();
    return { altura: r.height, sobra: coluna.width - r.width };
  });
  expect(medida.altura).toBeGreaterThanOrEqual(44);
  expect(medida.sobra).toBeLessThanOrEqual(24 + 1); // só o recuo de 12 px de cada lado
});

test("tema escuro: Conexões com o painel aberto", async () => {
  await page.evaluate(() => localStorage.setItem("deskcomm-theme", "dark"));
  await abrir(page, "/app/connections");
  await capturar(page, "conexoes-1440-escuro-fechado");
  await botao(page).click();
  await page.getByTestId("aprenda-aqui-aula").first().click();
  await capturar(page, "conexoes-1440-escuro-aula");
  await page.keyboard.press("Escape");
  await page.evaluate(() => localStorage.setItem("deskcomm-theme", "light"));
});

test("aceite 7: em espanhol, o aviso de tradução acima do texto em português", async () => {
  await abrir(page, "/app/connections");
  const seletor = page.getByTestId("seletor-de-idioma");
  await page.evaluate(() => {
    (window as unknown as { __antes?: boolean }).__antes = true;
  });
  await seletor.click();
  await page.getByTestId("idioma-es").click();
  await page.waitForFunction(
    () => !(window as unknown as { __antes?: boolean }).__antes,
    undefined,
    { timeout: ESPERA },
  );
  await expect(seletor).toHaveText("ES", { timeout: ESPERA });

  await expect(botao(page)).toHaveText(/Aprende aquí\s*6 clases$/);
  await botao(page).click();
  await page.getByTestId("aprenda-aqui-aula").first().click();
  const aviso = painel(page).getByText("Esta lección todavía no tiene traducción");
  await expect(aviso).toBeVisible();
  const objetivo = painel(page).getByText(/^Saber onde ficam os seus números/);
  const ordem = await aviso.evaluate(
    (a, o) => Boolean(a.compareDocumentPosition(o as Node) & Node.DOCUMENT_POSITION_FOLLOWING),
    await objetivo.elementHandle(),
  );
  expect(ordem, "o aviso vem ACIMA do texto em português").toBe(true);
  await capturar(page, "conexoes-1440-espanhol");
  await page.keyboard.press("Escape");

  await seletor.click();
  await page.getByTestId("idioma-pt-BR").click();
  await expect(seletor).toHaveText("PT", { timeout: ESPERA });
});

test.describe("celular", () => {
  for (const largura of [390, 320]) {
    test(`aceite 5: a ${largura} px o botão cabe e o painel ocupa a tela`, async ({ browser }) => {
      const opcoes = {
        viewport: { width: largura, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        locale: "pt-BR",
      };
      const cel = await browser.newPage(opcoes);
      esperarARevelacaoNasCargas(cel);
      await loginComoAdmin(cel, creds);
      for (const [rota, nome] of [
        ["/app/connections", "conexoes"],
        ["/app/kanban", "kanban"],
        ["/app/inbox", "inbox"],
      ] as const) {
        await abrir(cel, rota);
        const b = await botao(cel).boundingBox();
        expect(b, rota).not.toBeNull();
        expect(b!.x + b!.width, `${rota}: o botão passa da tela`).toBeLessThanOrEqual(largura);
        expect(
          await cel.evaluate(() => document.documentElement.scrollWidth),
          `${rota}: rolagem lateral`,
        ).toBeLessThanOrEqual(largura);
        if (largura === 390) await capturar(cel, `${nome}-390-fechado`);
        await botao(cel).click();
        await expect(cel.getByTestId("aprenda-aqui-aula").first()).toBeVisible({ timeout: ESPERA });
        expect(await painel(cel).evaluate((el) => el.getBoundingClientRect().width)).toBe(largura);
        if (largura === 390) await capturar(cel, `${nome}-390-lista`);
        await cel.getByTestId("aprenda-aqui-aula").first().click();
        if (largura === 390) await capturar(cel, `${nome}-390-aula`);
        await cel.getByRole("button", { name: "Fechar" }).click();
        await expect(painel(cel)).toHaveCount(0);
      }
      await cel.close();
    });
  }
});

test("aceite 2: o agent vê o botão numa tela escondida do menu dele, com o aviso de permissão", async ({
  browser,
}) => {
  const r = await db
    .from("user_organizations")
    .update({ interface_settings: { preset: "simplificada", destinos: ["/app/inbox"] } })
    .eq("organization_id", orgId)
    .eq("user_id", creds.users.agent!.id);
  if (r.error) throw r.error;

  const ag = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "pt-BR" });
  esperarARevelacaoNasCargas(ag);
  await ag.goto("/login");
  await ag.locator("#email").fill(creds.users.agent!.email);
  await ag.locator("#password").fill(creds.password);
  await ag.getByRole("button", { name: "Entrar", exact: true }).click();
  await ag.waitForURL(/\/app\//, { timeout: ESPERA });

  // A interface dele só mostra a Inbox; Funis não está no menu.
  await expect(ag.locator('nav a[href="/app/kanban"]')).toHaveCount(0);
  await abrir(ag, "/app/kanban");
  await expect(botao(ag)).toHaveText(/7 aulas$/);
  await botao(ag).click();
  await ag.getByTestId("aprenda-aqui-aula").first().click();
  await expect(ag.getByTestId("aprenda-aqui-aviso-de-papel")).toHaveText(
    "Parte desta lição pode exigir permissão de administrador",
  );
  await ag.screenshot({ path: `${EVIDENCIA}/kanban-1440-agent-aviso.png` });
  await ag.close();
});
