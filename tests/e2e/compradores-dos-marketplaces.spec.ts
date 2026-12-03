/**
 * E2E [P0] — Compradores dos marketplaces pelo Bling, pela tela (MP1, critério 244).
 *
 * Banco fresco do baseline, app em `next start`, e o Bling SIMULADO num servidor
 * HTTP de verdade em 127.0.0.1:3989 (`BLING_API_BASE_URL_TESTE`, que só vale com o
 * app em loopback). Nenhuma credencial real: o id e o segredo são os do simulado.
 *
 *   1. o admin salva as credenciais e clica Conectar: o navegador vai ao
 *      `/oauth/authorize` do simulado e volta pelo callback, conectado;
 *   2. o cron lê a conta e para no ENSAIO: zero linha no CRM, uma loja que o
 *      Bling não descreve aparece como pendente;
 *   3. Importar → o cron materializa até "em dia";
 *   4. a lista de Contatos abre já filtrada por `mkt:recorrente`;
 *   5. a ficha mostra marcações, campos em R$ e "Pedidos dos marketplaces (Bling)";
 *   6. "Levar ao funil": prévia, Confirmar, cron → os cards no quadro MktPlaces.
 *
 * Self-contida: tudo nasce pelo service role e morre no `finally`.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import type { Server } from "node:http";

import { test, expect, type APIRequestContext } from "./helpers/test";
import { criarPessoa, db, entrar, inserir } from "./helpers/cobranca";
import { BlingSimulado, servirBlingSimulado } from "../helpers/bling-simulado";

const sufixo = randomUUID().slice(0, 8);
const EVIDENCIA = "evidence/mp1";
const PORTA = 3989;
const LOJA_ML = 201;
const LOJA_SHOPEE = 202;
const LOJA_DESCONHECIDA = 299;

/** CPF válido a partir de 9 dígitos (o mesmo gerador do cenário dos testes de unidade). */
function cpf(base: string): string {
  const d = base.padStart(9, "0").slice(0, 9).split("").map(Number);
  const dv = (n: number[]) => {
    const s = n.reduce((a, x, i) => a + x * (n.length + 1 - i), 0);
    const r = (s * 10) % 11;
    return r === 10 ? 0 : r;
  };
  const d1 = dv(d);
  return [...d, d1, dv([...d, d1])].join("");
}
const diasAtras = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

function segredoInterno(): string {
  const s = process.env.INTERNAL_CRON_SECRET || process.env.INTERNAL_SECRET;
  if (!s) throw new Error("sem INTERNAL_CRON_SECRET/INTERNAL_SECRET no ambiente do e2e");
  return s;
}

async function faseDe(org: string): Promise<string | null> {
  const r = await db.from("bling_estado").select("fase").eq("organization_id", org).maybeSingle();
  if (r.error) throw r.error;
  return (r.data as { fase: string } | null)?.fase ?? null;
}

/** Roda o cron do Bling (uma fase por chamada) até a condição valer. */
async function cronAte(request: APIRequestContext, org: string, rotulo: string, pronto: () => Promise<boolean>, max = 40): Promise<void> {
  for (let i = 0; i < max; i++) {
    if (await pronto()) return;
    const r = await request.post("/api/v1/cron/bling", { headers: { authorization: `Bearer ${segredoInterno()}` } });
    expect(r.status(), await r.text()).toBe(200);
  }
  if (await pronto()) return;
  // O motivo, para quem lê a falha: o último erro do estado e das execuções (sem dado pessoal).
  const est = await db.from("bling_estado").select("fase, ultimo_erro, falhas_seguidas").eq("organization_id", org).maybeSingle();
  const exe = await db.from("bling_execucoes").select("fase, erro").eq("organization_id", org).order("iniciado_em", { ascending: false }).limit(3);
  throw new Error(`${rotulo}: não aconteceu em ${max} rodadas do cron — estado ${JSON.stringify(est.data)}, execuções ${JSON.stringify(exe.data)}`);
}

async function contar(tabela: string, org: string): Promise<number> {
  const r = await db.from(tabela).select("id", { count: "exact", head: true }).eq("organization_id", org);
  if (r.error) throw r.error;
  return r.count ?? -1;
}

test("[P0] Bling: conectar, ensaio, importar, compradores filtrados, ficha e levar ao funil", async ({ page, request }) => {
  test.setTimeout(420_000);
  page.setDefaultTimeout(20_000);
  mkdirSync(EVIDENCIA, { recursive: true });
  const pessoas: string[] = [];
  let org: string | null = null;
  let servidor: Server | null = null;

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3001";
  const sim = new BlingSimulado({
    empresaId: `e2e${sufixo.replace(/\D/g, "").slice(0, 6) || "1"}`,
    callback: `${appUrl}/api/v1/integrations/bling/callback`,
    agora: () => new Date(Date.now() - 5000),
  });
  sim.canais = [
    { id: LOJA_ML, descricao: "Mercado Livre", tipo: "MercadoLivre", situacao: 1 },
    { id: LOJA_SHOPEE, descricao: "Shopee", tipo: "Shopee", situacao: 1 },
  ];
  // Ana: duas compras no ML → recorrente. Bruno: duas na Shopee → recorrente.
  // Carla: uma no ML → único. Davi: só numa loja que o Bling não descreve → pendente.
  sim.contato({ id: 1, nome: `Ana Recorrente ${sufixo}`, tipo: "F", numeroDocumento: cpf("123456781"), celular: "11987650001", uf: "SP", municipio: "São Paulo" });
  sim.contato({ id: 2, nome: `Bruno Shopee ${sufixo}`, tipo: "F", numeroDocumento: cpf("223456782"), celular: "21987650002", uf: "RJ" });
  sim.contato({ id: 3, nome: `Carla Unica ${sufixo}`, tipo: "F", numeroDocumento: cpf("323456783"), uf: "MG" });
  sim.contato({ id: 4, nome: `Davi Loja Nova ${sufixo}`, tipo: "F", numeroDocumento: cpf("423456784"), uf: "PR" });
  sim.pedido({ id: 9001, numero: 101, data: diasAtras(40), total: 150, contatoId: 1, situacaoId: 9, lojaId: LOJA_ML });
  sim.pedido({ id: 9002, numero: 102, data: diasAtras(10), total: 210.5, contatoId: 1, situacaoId: 9, lojaId: LOJA_ML });
  sim.pedido({ id: 9003, numero: 103, data: diasAtras(60), total: 80, contatoId: 2, situacaoId: 9, lojaId: LOJA_SHOPEE });
  sim.pedido({ id: 9004, numero: 104, data: diasAtras(20), total: 95.9, contatoId: 2, situacaoId: 9, lojaId: LOJA_SHOPEE });
  sim.pedido({ id: 9005, numero: 105, data: diasAtras(5), total: 49.9, contatoId: 3, situacaoId: 9, lojaId: LOJA_ML });
  sim.pedido({ id: 9006, numero: 106, data: diasAtras(3), total: 300, contatoId: 4, situacaoId: 9, lojaId: LOJA_DESCONHECIDA });

  try {
    servidor = await servirBlingSimulado(sim, PORTA);

    const admin = await criarPessoa("admin-bling", sufixo);
    pessoas.push(admin.id);
    org = await inserir("organizations", { slug: `bling-e2e-${sufixo}`, display_name: `Loja Bling ${sufixo}`, legal_name: "Loja Bling", onboarded_at: new Date().toISOString() });
    const v = await db.from("user_organizations").insert({ organization_id: org, user_id: admin.id, role: "admin", accepted_at: new Date().toISOString() });
    if (v.error) throw v.error;
    const leadsAntes = await contar("crm_leads", org);

    // ── 1. Credenciais e Conectar ───────────────────────────────────────────
    await entrar(page, admin.email);
    await page.goto("/app/integrations/bling");
    await expect(page.getByRole("heading", { name: "Bling — compradores dos marketplaces" })).toBeVisible();
    await page.getByLabel("Client ID do aplicativo").fill(sim.clientId);
    await page.getByLabel("Client secret do aplicativo").fill(sim.clientSecret);
    await page.getByRole("button", { name: "Salvar credenciais" }).click();
    await expect(page.getByRole("button", { name: "Conectar" })).toBeEnabled();
    await page.screenshot({ path: `${EVIDENCIA}/01-credenciais-salvas.png`, fullPage: true });
    await page.getByRole("button", { name: "Conectar" }).click();
    await page.waitForURL(/\/app\/integrations\/bling\?conectado=1/, { timeout: 60_000 });
    await expect(page.getByTestId("bling-estado-da-conexao")).toHaveText(/Conectad/);
    const html = await page.content();
    expect(html.includes(sim.clientSecret), "o segredo apareceu na tela").toBe(false);
    const conexao = await db.from("bling_conexoes").select("estado").eq("organization_id", org).single();
    if (conexao.error) throw conexao.error;
    expect(conexao.data.estado).toBe("conectada");
    expect(JSON.stringify(conexao.data).includes(sim.clientSecret)).toBe(false);
    await page.screenshot({ path: `${EVIDENCIA}/02-conectado.png`, fullPage: true });

    // ── 2. Ensaio: nada no CRM, uma loja pendente ───────────────────────────
    const o = org;
    await cronAte(request, o, "ensaio", async () => (await faseDe(o)) === "aguardando_importar");
    expect(await contar("contacts", o), "o ensaio criou contato").toBe(0);
    expect(await contar("crm_leads", o), "o ensaio criou negócio").toBe(leadsAntes);
    await page.goto("/app/integrations/bling");
    await expect(page.getByTestId("bling-ensaio")).toBeVisible();
    // Quatro lidos (o da loja pendente conta como lido); só três viram ficha depois do Importar.
    await expect(page.getByTestId("bling-ensaio-compradores")).toHaveText("4");
    await expect(page.getByTestId("bling-ensaio-lojas-pendentes")).toHaveText("1");
    // A regra padrão aparece na tela: Atendido conta, Cancelado não (nada marcado à mão).
    await expect(page.getByRole("checkbox", { name: "Atendido" })).toBeChecked();
    await expect(page.getByRole("checkbox", { name: "Cancelado" })).not.toBeChecked();
    await page.screenshot({ path: `${EVIDENCIA}/03-ensaio.png`, fullPage: true });

    // ── 3. Importar ─────────────────────────────────────────────────────────
    await page.getByRole("button", { name: "Importar" }).click();
    await expect(page.getByText("Importação confirmada.")).toBeVisible();
    await cronAte(request, o, "importação", async () => (await faseDe(o)) === "em_dia");
    expect(await contar("contacts", o), "a importação não criou as três fichas").toBe(3);
    expect(await contar("crm_leads", o), "a importação criou negócio").toBe(leadsAntes);

    // ── 4. Contatos, já filtrados ───────────────────────────────────────────
    await page.goto("/app/contacts?tag=mkt:recorrente");
    await expect(page.getByText(`Ana Recorrente ${sufixo}`)).toBeVisible();
    await expect(page.getByText(`Bruno Shopee ${sufixo}`)).toBeVisible();
    await expect(page.getByText(`Carla Unica ${sufixo}`)).toHaveCount(0);
    await expect(page.getByTestId("contatos-levar-ao-funil")).toBeVisible();
    await page.screenshot({ path: `${EVIDENCIA}/04-contatos-mkt-recorrente.png`, fullPage: true });

    // ── 5. A ficha ──────────────────────────────────────────────────────────
    const ana = await db.from("contacts").select("id, tags").eq("organization_id", o).ilike("name", `Ana Recorrente ${sufixo}`).single();
    if (ana.error) throw ana.error;
    expect(ana.data.tags).toEqual(expect.arrayContaining(["mkt", "mkt:recorrente", "mkt:ml"]));
    await page.goto(`/app/contacts/${ana.data.id}`);
    const pedidos = page.getByTestId("pedidos-dos-marketplaces");
    await expect(pedidos).toBeVisible();
    await expect(pedidos.getByText(/#L9001/)).toBeVisible();
    await expect(pedidos.getByText(/#L9002/)).toBeVisible();
    await expect(page.getByText("mkt:recorrente").first()).toBeVisible();
    await page.screenshot({ path: `${EVIDENCIA}/05-ficha-do-comprador.png`, fullPage: true });
    // Os campos "(Bling)" são campos de CONTATO do funil MktPlaces: a ficha os lê
    // (união dos funis, D7) e os mostra no Editar, como todo campo de contato.
    await page.getByRole("button", { name: "Editar", exact: true }).first().click();
    const gasto = page.getByLabel("Total gasto (Bling)");
    await expect(gasto).toBeVisible();
    await expect(gasto).toHaveValue(/360,50/);
    await page.screenshot({ path: `${EVIDENCIA}/05b-campos-do-bling-em-reais.png`, fullPage: true });
    await page.keyboard.press("Escape");

    // ── 6. Levar ao funil ───────────────────────────────────────────────────
    await page.goto("/app/contacts?tag=mkt:recorrente");
    await page.getByTestId("contatos-levar-ao-funil").click();
    await page.waitForURL(/\/app\/integrations\/bling\?.*tag=mkt%3Arecorrente/);
    await expect(page.locator("#bling-funil-marcacoes")).toHaveValue("mkt:recorrente");
    await page.getByRole("button", { name: "Ver prévia" }).click();
    await expect(page.getByTestId("bling-previa")).toContainText("Entram: 2");
    await page.screenshot({ path: `${EVIDENCIA}/06-previa-do-funil.png`, fullPage: true });
    await page.getByRole("button", { name: "Confirmar" }).click();
    await expect(page.getByText("Pedido na fila. Os negócios são criados nos próximos minutos.")).toBeVisible();
    await cronAte(request, o, "levar ao funil", async () => {
      const e = await db.from("bling_envios_ao_funil").select("estado").eq("organization_id", o);
      if (e.error) throw e.error;
      return (e.data ?? []).some((x) => x.estado === "concluido");
    });
    const funil = await db.from("crm_pipelines").select("id").eq("organization_id", o).eq("slug", "mktplaces").single();
    if (funil.error) throw funil.error;
    const negocios = await db.from("crm_leads").select("id").eq("organization_id", o).eq("pipeline_id", funil.data.id);
    if (negocios.error) throw negocios.error;
    expect(negocios.data.length).toBe(2);
    await page.goto(`/app/pipelines/${funil.data.id}`);
    const coluna = page.getByRole("heading", { name: "Selecionado", level: 2 });
    await expect(coluna).toBeVisible();
    await expect(page.getByText(`Ana Recorrente ${sufixo}`).first()).toBeVisible();
    await expect(page.getByText(`Bruno Shopee ${sufixo}`).first()).toBeVisible();
    await page.screenshot({ path: `${EVIDENCIA}/07-quadro-mktplaces.png`, fullPage: true });

    // Só leitura: o CRM nunca escreveu no Bling.
    const escritas = sim.chamadas.filter((c) => c.metodo !== "GET" && c.caminho.startsWith("/Api/v3/") && !c.caminho.includes("/oauth/"));
    expect(escritas, "o CRM escreveu no Bling").toEqual([]);
  } finally {
    if (servidor) await new Promise<void>((ok) => servidor?.close(() => ok()));
    if (org) {
      const apaga = await db.from("organizations").delete().eq("id", org);
      if (apaga.error) console.warn("limpeza da organização falhou", apaga.error.message);
    }
    for (const id of pessoas) await db.auth.admin.deleteUser(id);
  }
});
