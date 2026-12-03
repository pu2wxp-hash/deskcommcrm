/**
 * MP1 · critérios 228–241 — o motor do Bling de ponta a ponta, contra o Bling
 * SIMULADO e o banco falso (`tests/helpers`). O SQL de verdade (RLS, gatilho
 * de anonimização, funções) é provado em `pnpm test:db`.
 */
import { describe, expect, it } from "vitest";

import { TEXTOS_DOS_AVISOS } from "@/lib/bling/avisos";
import { concluirConexao, trocarDeConta } from "@/lib/bling/conexao";
import { gravarConfig, liberarComprador, retratoDoBling } from "@/lib/bling/tela";
import { sha256 } from "@/tests/helpers/banco-falso-do-bling";

import { ADMIN, type Cenario, cpf, diasAtras, LOJA_ML, LOJA_PROPRIA, LOJA_SHOPEE, montarCenario, ORG } from "./_cenario";

const CPF_ANA = cpf("123456789");
const CPF_BIA = cpf("987654321");
const CNPJ_LOJA = "11222333000181";

type Linha = Record<string, unknown>;

/** Duas Anas (ML e Shopee, mesmo CPF), uma Bia e uma compra só na loja própria. */
async function cenarioBase(): Promise<Cenario> {
  const c = await montarCenario();
  c.sim.contato({ id: 1, nome: "Ana Compradora", tipo: "F", numeroDocumento: CPF_ANA, celular: "11987654321", email: "ana@exemplo.com", uf: "SP" });
  c.sim.contato({ id: 2, nome: "Ana Compradora", tipo: "F", numeroDocumento: CPF_ANA, uf: "SP" });
  c.sim.contato({ id: 3, nome: "Bia Silva", tipo: "F", numeroDocumento: CPF_BIA, celular: "21998765432", uf: "RJ" });
  c.sim.contato({ id: 4, nome: "Caio Proprio", tipo: "F", numeroDocumento: cpf("111222333"), celular: "31991112222" });
  c.sim.pedido({ id: 10, data: diasAtras(10), total: 160.65, contatoId: 1, situacaoId: 9, lojaId: LOJA_ML });
  c.sim.pedido({ id: 11, data: diasAtras(40), total: 50, contatoId: 2, situacaoId: 9, lojaId: LOJA_SHOPEE });
  c.sim.pedido({ id: 12, data: diasAtras(200), total: 300, contatoId: 3, situacaoId: 9, lojaId: LOJA_ML });
  c.sim.pedido({ id: 13, data: diasAtras(5), total: 99, contatoId: 4, situacaoId: 9, lojaId: LOJA_PROPRIA });
  return c;
}

async function importado(c: Cenario): Promise<void> {
  await c.rodarAte((f) => f === "aguardando_importar");
  await c.importar();
  await c.rodarAte((f) => f === "completando" || f === "em_dia");
  await c.rodar(4);
}

const contatos = (c: Cenario) => c.banco.linhas("contacts");
const porNome = (c: Cenario, nome: string) => contatos(c).find((l) => l.name === nome) as Linha | undefined;
const tags = (l: Linha | undefined) => (l?.tags as string[] | undefined) ?? [];
const campos = (l: Linha | undefined) => (l?.custom_fields as Record<string, unknown> | undefined) ?? {};

/** Há um aviso ABERTO deste tipo na Central? */
const avisoAberto = (c: Cenario, tipo: keyof typeof TEXTOS_DOS_AVISOS) =>
  c.banco.linhas("agent_inbox_items", (l) => l.kind === "bling_aviso" && l.status === "open" && l.title === TEXTOS_DOS_AVISOS[tipo].titulo).length > 0;

/** Força a próxima chamada a rodar o incremental (e não o recálculo). */
function vencerIncremental(c: Cenario) {
  Object.assign(c.estado(), { ultimo_incremental_em: null, ultimo_recalculo_dia: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date()), recalcular_tudo: false });
}

describe("MP1 · 230 — ensaio", () => {
  it("só conta: nenhuma linha em contacts, companies, orders e crm_leads", async () => {
    const c = await cenarioBase();
    await c.rodarAte((f) => f === "aguardando_importar");
    for (const t of ["contacts", "companies", "orders", "crm_leads"]) expect(c.banco.linhas(t), t).toHaveLength(0);
    const e = c.estado().ensaio as Record<string, unknown>;
    expect(e).toMatchObject({ compradores: 2, pf: 2, pj: 0, recorrentes: 1, unicos: 1 });
    expect(e.por_canal).toEqual({ "Mercado Livre": 2, Shopee: 1 });
  });

  it("a tela mostra o valor EFETIVO de cada situação: a regra padrão aparece marcada", async () => {
    const c = await cenarioBase();
    await c.rodarAte((f) => f === "aguardando_importar");
    const r = await retratoDoBling(c.banco as never, ORG);
    // Nada marcado à mão: Atendido e Verificado contam, Em devolução e Cancelado não.
    expect(r.estado?.situacoes_marcadas).toMatchObject({ "9": true, "24": true, "12": false, "6": false, "834635": false });
    await gravarConfig(c.banco as never, ORG, { situacoes_marcadas: { "6": true } });
    const depois = await retratoDoBling(c.banco as never, ORG);
    expect(depois.estado?.situacoes_marcadas).toMatchObject({ "6": true, "9": true });
  });
});

describe("MP1 · 228, 231 — materialização", () => {
  it("o mesmo CPF no ML e na Shopee vira UMA ficha com mkt:ml e mkt:shopee; funil e campos, nenhum negócio", async () => {
    const c = await cenarioBase();
    await importado(c);
    const anas = contatos(c).filter((l) => l.name === "Ana Compradora");
    expect(anas).toHaveLength(1);
    expect(tags(anas[0])).toEqual(expect.arrayContaining(["mkt", "mkt:ml", "mkt:shopee", "mkt:recorrente", "mkt:pf"]));
    expect(c.banco.linhas("crm_pipelines", (l) => l.slug === "mktplaces")).toHaveLength(1);
    expect(c.banco.linhas("crm_stages", (l) => l.slug === "selecionado")).toHaveLength(1);
    expect(c.banco.linhas("crm_leads")).toHaveLength(0);
    const o = c.banco.linhas("orders", (l) => l.external_id === "bling:998877:10")[0]!;
    expect(o).toMatchObject({ total_cents: 16065, currency: "BRL", contact_id: anas[0]!.id });
  });

  it("rodar de novo (recálculo de tudo) não duplica fichas, pedidos nem campos", async () => {
    const c = await cenarioBase();
    await importado(c);
    const antes = { fichas: contatos(c).length, pedidos: c.banco.linhas("orders").length, ana: structuredClone(porNome(c, "Ana Compradora")) };
    c.estado().recalcular_tudo = true;
    await c.rodar(6);
    expect(contatos(c)).toHaveLength(antes.fichas);
    expect(c.banco.linhas("orders")).toHaveLength(antes.pedidos);
    expect(campos(porNome(c, "Ana Compradora"))).toEqual(campos(antes.ana));
  });
});

describe("MP1 · 229 — achar a ficha", () => {
  it("CPF reaproveitado sem sobrescrever; WhatsApp sem CPF com o mesmo celular reaproveitado; outro CPF vira conflito; sem decrypt_cpf", async () => {
    const c = await cenarioBase();
    // Ana já existe pelo CPF, com outro nome e e-mail: nada é sobrescrito.
    c.banco.inserir("contacts", { organization_id: ORG, name: "Ana (cliente antiga)", cpf_hash: sha256(CPF_ANA), email: "antigo@exemplo.com", source: "manual" });
    // Bia escreveu no WhatsApp, sem CPF, com o mesmo celular.
    c.banco.inserir("contacts", { organization_id: ORG, name: "Bia WhatsApp", phone_number: "+5521998765432", source: "whatsapp" });
    // Caio tem uma ficha com OUTRO CPF e o mesmo celular (o pedido dele é da loja própria e
    // não conta; aqui damos a ele um pedido do ML).
    c.sim.alterarPedido(13, { lojaId: LOJA_ML });
    c.banco.inserir("contacts", { organization_id: ORG, name: "Outro Titular", phone_number: "+5531991112222", cpf_hash: sha256(cpf("555666777")), source: "manual" });
    await importado(c);

    const ana = porNome(c, "Ana (cliente antiga)")!;
    expect(ana.email).toBe("antigo@exemplo.com");
    expect(tags(ana)).toContain("mkt:ml");
    expect(porNome(c, "Ana Compradora")).toBeUndefined();

    const bia = porNome(c, "Bia WhatsApp")!;
    expect(tags(bia)).toContain("mkt");
    expect(bia.cpf_hash).toBe(sha256(CPF_BIA));
    expect(String(bia.cpf_encrypted)).toMatch(/^\\x/);
    expect(contatos(c).filter((l) => l.phone_number === "+5521998765432")).toHaveLength(1);

    expect(tags(porNome(c, "Outro Titular"))).not.toContain("mkt");
    const caio = c.banco.linhas("bling_compradores", (l) => l.doc_hash === sha256(cpf("111222333")))[0]!;
    expect(caio.contact_id).not.toBe(porNome(c, "Outro Titular")!.id);

    expect(c.banco.rpcs.map((r) => r.nome)).not.toContain("decrypt_cpf");
  });
});

describe("MP1 · 232 — sem efeito colateral", () => {
  it("importar não escreve em negócios, conversas, filas, eventos nem campanhas", async () => {
    const c = await cenarioBase();
    await importado(c);
    const tocadas = new Set(c.banco.escritas.map((e) => e.tabela));
    for (const t of [
      "crm_leads",
      "conversations",
      "messages",
      "event_log",
      "followup_flow_pointers",
      "followup_executions",
      "automation_rules",
      "automation_executions",
      "outbound_queue",
      "webhook_deliveries",
      "agent_runs",
      "crm_lead_risk_states",
      "campaign_recipients",
    ]) {
      expect(tocadas.has(t), t).toBe(false);
    }
  });
});

describe("MP1 · 240 — lojas", () => {
  it("loja que o Bling não descreve fica pendente já no ensaio e não materializa", async () => {
    const c = await cenarioBase();
    c.sim.contato({ id: 8, nome: "Gil Desconhecido", tipo: "F", numeroDocumento: cpf("222333444"), celular: "51993332222" });
    c.sim.pedido({ id: 16, data: diasAtras(2), total: 45, contatoId: 8, situacaoId: 9, lojaId: 299 });
    await c.rodarAte((f) => f === "aguardando_importar");
    expect((c.estado().ensaio as Record<string, unknown>).lojas_pendentes).toEqual(["299"]);
    await c.importar();
    await c.rodarAte((f) => f === "completando" || f === "em_dia");
    await c.rodar(3);
    expect(porNome(c, "Gil Desconhecido")).toBeUndefined();
    expect(porNome(c, "Ana Compradora")).toBeDefined();
  });

  it("loja própria não gera comprador; loja nova depois da importação fica pendente, sem materializar, com aviso", async () => {
    const c = await cenarioBase();
    await importado(c);
    expect(c.banco.linhas("bling_compradores", (l) => l.doc_hash === sha256(cpf("111222333")))).toHaveLength(0);
    expect(porNome(c, "Caio Proprio")).toBeUndefined();

    c.sim.canais.push({ id: 204, descricao: "Loja nova", tipo: "Netshoes", situacao: 1 });
    c.sim.contato({ id: 5, nome: "Dani Nova", tipo: "F", numeroDocumento: cpf("444555666"), celular: "41997776666" });
    c.sim.pedido({ id: 14, data: diasAtras(1), total: 70, contatoId: 5, situacaoId: 9, lojaId: 204 });
    vencerIncremental(c);
    await c.rodar(3);
    expect((c.estado().mapa_lojas as Record<string, string>)["204"]).toBe("pendente");
    expect(porNome(c, "Dani Nova")).toBeUndefined();
    expect(avisoAberto(c, "loja_pendente")).toBe(true);
  });
});

describe("MP1 · 234 — compra nova", () => {
  it("um pedido que passa a contar vira UMA atividade, mesmo oscilando Atendido → Cancelado → Atendido", async () => {
    const c = await cenarioBase();
    await importado(c);
    const ana = porNome(c, "Ana Compradora")!;
    const pipelineId = c.estado().pipeline_id as string;
    const lead = c.banco.inserir("crm_leads", { organization_id: ORG, pipeline_id: pipelineId, contact_id: ana.id, status: "open", source: "bling" });

    c.sim.pedido({ id: 20, data: diasAtras(0), total: 80, contatoId: 1, situacaoId: 9, lojaId: LOJA_ML });
    vencerIncremental(c);
    await c.rodar(2);
    const atividades = () => c.banco.linhas("crm_lead_activities", (l) => l.lead_id === lead.id && l.type === "bling_compra_nova");
    expect(atividades()).toHaveLength(1);

    c.sim.alterarPedido(20, { situacaoId: 12 });
    vencerIncremental(c);
    await c.rodar(2);
    c.sim.alterarPedido(20, { situacaoId: 9 });
    vencerIncremental(c);
    await c.rodar(2);
    expect(atividades()).toHaveLength(1);
  });
});

describe("MP1 · 235 — apagado e anonimizado", () => {
  it("ficha apagada: comprador ignorado e pedidos órfãos apagados; Liberar traz a ficha com os pedidos", async () => {
    const c = await cenarioBase();
    await importado(c);
    const bia = porNome(c, "Bia Silva")!;
    await c.banco.from("contacts").delete().eq("id", bia.id);
    c.estado().recalcular_tudo = true;
    await c.rodar(4);
    const comp = c.banco.linhas("bling_compradores", (l) => l.doc_hash === sha256(CPF_BIA))[0]!;
    expect(comp).toMatchObject({ ignorado: true, ignorado_motivo: "apagado_por_uma_pessoa" });
    expect(c.banco.linhas("orders", (l) => l.external_id === "bling:998877:12")).toHaveLength(0);
    expect(porNome(c, "Bia Silva")).toBeUndefined();

    expect(await liberarComprador(c.banco as never, ORG, comp.id as string)).toBe("liberado");
    // O liberado volta na próxima passada do incremental (de hora em hora).
    vencerIncremental(c);
    await c.rodar(2);
    const volta = porNome(c, "Bia Silva")!;
    expect(volta).toBeDefined();
    expect(c.banco.linhas("orders", (l) => l.external_id === "bling:998877:12")[0]!.contact_id).toBe(volta.id);
  });

  it("ficha anonimizada: ignorada para sempre, sem Liberar, sem recriar pedidos e sem hash do CPF", async () => {
    const c = await cenarioBase();
    await importado(c);
    const bia = porNome(c, "Bia Silva")!;
    await c.banco.from("contacts").update({ is_anonymized: true, name: "Cliente Anonimizado #1", cpf_hash: null, cpf_encrypted: null, phone_number: null }).eq("id", bia.id);
    const comp = c.banco.linhas("bling_compradores", (l) => l.contact_id === bia.id || l.ignorado_para_sempre === true)[0]!;
    expect(comp.ignorado_para_sempre).toBe(true);
    expect(await liberarComprador(c.banco as never, ORG, comp.id as string)).toBe("para_sempre");

    c.estado().recalcular_tudo = true;
    await c.rodar(4);
    vencerIncremental(c);
    c.sim.alterarPedido(12, { total: 301 });
    await c.rodar(3);
    expect(c.banco.linhas("bling_pedidos", (l) => Number(l.id) === 12)).toHaveLength(0);
    const tudo = JSON.stringify([...c.banco.tabelas.entries()].filter(([t]) => t.startsWith("bling_")));
    expect(tudo).not.toContain(sha256(CPF_BIA));
    const fora = JSON.stringify(["orders", "crm_leads", "companies", "api_audit_log"].map((t) => c.banco.linhas(t)));
    expect(fora).not.toContain(CPF_BIA);
  });
});

describe("MP1 · 236 — mesclagem", () => {
  it("dois compradores numa ficha só: a classificação é somada", async () => {
    const c = await cenarioBase();
    await importado(c);
    const ana = porNome(c, "Ana Compradora")!;
    const bia = porNome(c, "Bia Silva")!;
    // A mescla do CRM aponta a ficha da Bia para a da Ana e leva os compradores junto.
    await c.banco.from("contacts").update({ is_merged_into: ana.id }).eq("id", bia.id);
    await c.banco.from("bling_compradores").update({ contact_id: ana.id }).eq("contact_id", bia.id);
    c.estado().recalcular_tudo = true;
    await c.rodar(4);
    expect(campos(porNome(c, "Ana Compradora"))).toMatchObject({ bling_compras: 3, bling_pedidos: 3 });
  });
});

describe("MP1 · 237 — carga", () => {
  it("terminado o recálculo do dia, a próxima chamada vencida é do incremental (o cursor do recálculo sai)", async () => {
    const c = await cenarioBase();
    await importado(c);
    c.estado().recalcular_tudo = true;
    const r = await c.rodar(3);
    expect(r[0]!.fase).toBe("recalculo");
    expect(r.slice(1).every((x) => x.fase !== "recalculo")).toBe(true);
    expect((c.estado().cursores as Record<string, unknown>).recalculo).toBeNull();
    c.estado().ultimo_incremental_em = null;
    expect((await c.rodar())[0]!.fase).toBe("incremental");
  });

  it("429 diário: bloqueia o dia e testa uma chamada por hora", async () => {
    const c = await cenarioBase();
    c.sim.limiteDiario = true;
    const r = await c.rodar();
    expect(r[0]!.erro).toBe("limite_diario");
    const e = c.estado();
    expect(e.bloqueado_dia_desde).toBeTruthy();
    const proximo = Date.parse(String(e.proximo_teste_em)) - Date.now();
    expect(proximo).toBeGreaterThan(50 * 60_000);
    expect(proximo).toBeLessThanOrEqual(61 * 60_000);
    const antes = c.sim.chamadasDaApi().length;
    await c.rodar();
    expect(c.sim.chamadasDaApi().length).toBe(antes);
  });

  it("uma ação da tela durante a fase faz a fase descartar o trabalho, pela geração", async () => {
    const c = await cenarioBase();
    let mexeu = false;
    c.sim.aoServirPagina = () => {
      if (mexeu) return;
      mexeu = true;
      void gravarConfig(c.banco as never, ORG, { faixas: { ticket_baixo: 100, ticket_alto: 500 } });
    };
    const r = await c.rodar();
    expect(r[0]!.contagens.geracao_mudou).toBe(1);
  });
});

describe("MP1 · 238 — mudanças", () => {
  it("pedido de 200 dias que vai de Atendido para Em devolução perde a compra pelo incremental", async () => {
    const c = await cenarioBase();
    await importado(c);
    expect(campos(porNome(c, "Bia Silva")).bling_compras).toBe(1);
    c.sim.alterarPedido(12, { situacaoId: 834635 });
    vencerIncremental(c);
    await c.rodar(2);
    expect(campos(porNome(c, "Bia Silva")).bling_compras ?? 0).toBe(0);
    expect(tags(porNome(c, "Bia Silva"))).toContain("mkt:sem-compra");
  });

  it("sumidos: acima de 2% nada é marcado e há aviso", async () => {
    const c = await cenarioBase();
    await importado(c);
    c.sim.pedidos.delete(11);
    Object.assign(c.estado(), { ultimos_sumidos_em: null, ultimo_incremental_em: new Date().toISOString(), ultimo_recalculo_dia: new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date()) });
    await c.rodar(3);
    expect(c.banco.linhas("bling_pedidos", (l) => l.excluido === true)).toHaveLength(0);
    expect(avisoAberto(c, "sumidos")).toBe(true);
  });
});

describe("MP1 · 239 — dados", () => {
  it("repasse vai para o campo; celular em phone_number e fixo em contact_phones; apelido de fantasia; endereço só preenche o vazio", async () => {
    const c = await cenarioBase();
    c.sim.contato({ id: 3, nome: "Bia Silva", fantasia: "biazinha", tipo: "F", numeroDocumento: CPF_BIA, celular: "21998765432", telefone: "2133334444", email: "abc123@mail.mercadolivre.com", uf: "RJ", municipio: "Rio de Janeiro", bairro: "Centro", endereco: "Rua A", cep: "20000000" });
    c.banco.inserir("contacts", { organization_id: ORG, name: "Bia Silva", cpf_hash: sha256(CPF_BIA), city: "Niterói", source: "manual" });
    await importado(c);
    const bia = porNome(c, "Bia Silva")!;
    expect(bia.email ?? null).toBeNull();
    expect(campos(bia)).toMatchObject({ bling_email_repasse: "abc123@mail.mercadolivre.com", bling_apelido: "biazinha" });
    expect(bia.city).toBe("Niterói");
    expect(bia.district).toBe("Centro");
    expect(c.banco.linhas("contact_phones", (l) => l.contact_id === bia.id).map((l) => l.phone_number)).toEqual(["+552133334444"]);
  });

  it("mudar o mapa de uma loja recalcula as marcações; os campos de dinheiro são em reais", async () => {
    const c = await cenarioBase();
    await importado(c);
    expect(campos(porNome(c, "Ana Compradora")).bling_total_gasto).toBe(210.65);
    await gravarConfig(c.banco as never, ORG, { mapa_lojas: { [String(LOJA_SHOPEE)]: "ignorar" } });
    await c.rodar(4);
    const ana = porNome(c, "Ana Compradora")!;
    expect(tags(ana)).not.toContain("mkt:shopee");
    expect(campos(ana).bling_total_gasto).toBe(160.65);
  });
});

describe("MP1 · 241 — módulo de empresas", () => {
  it("desligado, o PJ entra só como ficha; ligado, o recálculo cria a empresa", async () => {
    const c = await cenarioBase();
    c.sim.contato({ id: 6, nome: "Loja Exemplo Ltda", tipo: "J", numeroDocumento: CNPJ_LOJA, celular: "11955554444" });
    c.sim.pedido({ id: 15, data: diasAtras(3), total: 500, contatoId: 6, situacaoId: 9, lojaId: LOJA_ML });
    await importado(c);
    expect(porNome(c, "Loja Exemplo Ltda")).toBeDefined();
    expect(c.banco.linhas("companies")).toHaveLength(0);
    c.empresasLigadas = true;
    c.estado().recalcular_tudo = true;
    await c.rodar(4);
    expect(c.banco.linhas("companies")).toHaveLength(1);
    const linha = JSON.stringify(c.banco.linhas("api_audit_log"));
    expect(linha).not.toContain(CNPJ_LOJA);
  });

  it("229: o PJ acha o contato principal da empresa por company_people, sem ficha nova", async () => {
    const c = await cenarioBase();
    c.empresasLigadas = true;
    const EMPRESA = "00000000-0000-4000-8000-00000000c0c0";
    const PESSOA = "00000000-0000-4000-8000-00000000beef";
    c.banco.inserir("companies", { id: EMPRESA, organization_id: ORG, cnpj: CNPJ_LOJA, normalized_cnpj: CNPJ_LOJA, legal_name: "Loja Exemplo Ltda" });
    c.banco.inserir("contacts", { organization_id: ORG, name: "Pedro Dono", person_id: PESSOA, created_at: new Date(Date.now() - 86_400_000).toISOString() });
    c.banco.inserir("company_people", { organization_id: ORG, company_id: EMPRESA, person_id: PESSOA, is_primary: true });
    c.sim.contato({ id: 6, nome: "Loja Exemplo Ltda", tipo: "J", numeroDocumento: CNPJ_LOJA });
    c.sim.pedido({ id: 15, data: diasAtras(3), total: 500, contatoId: 6, situacaoId: 9, lojaId: LOJA_ML });
    await importado(c);
    expect(porNome(c, "Loja Exemplo Ltda"), "criou ficha nova em vez de usar o contato principal").toBeUndefined();
    expect(tags(porNome(c, "Pedro Dono"))).toEqual(expect.arrayContaining(["mkt", "mkt:pj", "mkt:ml"]));
    expect(c.banco.linhas("companies")).toHaveLength(1);
  });
});

/** Um comprador com `n` pedidos no ML, um por dia, dos últimos `n` dias (até 89). */
async function muitosPedidos(n: number, primeiroId = 1000): Promise<Cenario> {
  const c = await montarCenario();
  c.sim.contato({ id: 7, nome: "Eva Frequente", tipo: "F", numeroDocumento: cpf("777888999"), celular: "11944443333" });
  for (let i = 0; i < n; i++) c.sim.pedido({ id: primeiroId + i, data: diasAtras(1 + (i % 89)), total: 10, contatoId: 7, situacaoId: 9, lojaId: LOJA_ML });
  return c;
}

const hojeSP = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
/** Só os sumidos vencidos na próxima chamada. */
function vencerSumidos(c: Cenario) {
  Object.assign(c.estado(), { ultimos_sumidos_em: null, ultimo_incremental_em: new Date().toISOString(), ultimo_recalculo_dia: hojeSP(), recalcular_tudo: false });
}

describe("MP1 · 226 — trocar de conta e sumidos", () => {
  it("os pedidos da conta antiga ficam congelados e nenhum vira sumido", async () => {
    const c = await cenarioBase();
    await importado(c);
    await trocarDeConta(c.deps(), ORG);
    await concluirConexao(c.deps(), { orgId: ORG, userId: ADMIN, code: c.sim.emitirCodigo("111222") });
    // A organização já importou: a conta nova é lida e materializada sem novo ensaio.
    expect(c.estado().fase).toBe("lendo");
    await c.rodarAte((f) => f === "completando" || f === "em_dia");
    vencerSumidos(c);
    await c.rodar(3);
    expect(c.banco.linhas("bling_pedidos", (l) => l.excluido === true)).toHaveLength(0);
    expect(c.banco.linhas("bling_compradores", (l) => l.bling_empresa_id === "998877").every((l) => l.congelado === true)).toBe(true);
    expect(c.banco.linhas("orders", (l) => String(l.external_id).startsWith("bling:998877:"))).toHaveLength(3);
  });
});

describe("MP1 · 237 — carga: cursor e conferência de ids", () => {
  it("a leitura cortada pelo teto do dia retoma do cursor, sem reler do começo", async () => {
    const corrida = await muitosPedidos(250);
    await corrida.rodarAte((f) => f === "aguardando_importar");
    const semCorte = corrida.sim.chamadasDaApi().filter((ch) => ch.caminho === "/Api/v3/pedidos/vendas").length;

    const c = await muitosPedidos(250);
    c.estado().teto_diario = 12;
    await c.rodar();
    expect(c.estado().fase).toBe("lendo");
    expect((c.estado().cursores as Record<string, unknown>).leitura).toBeTruthy();
    c.estado().teto_diario = 50_000;
    await c.rodarAte((f) => f === "aguardando_importar");
    const comCorte = c.sim.chamadasDaApi().filter((ch) => ch.caminho === "/Api/v3/pedidos/vendas").length;
    expect(comCorte).toBeLessThanOrEqual(semCorte + 1);
    expect(c.banco.linhas("bling_pedidos")).toHaveLength(250);
  });

  it("um pedido excluído no meio da paginação não esconde o vizinho: a conferência de ids pega", async () => {
    const c = await muitosPedidos(250);
    let apagou = false;
    c.sim.aoServirPagina = (pagina) => {
      if (apagou || pagina !== 1) return;
      apagou = true;
      c.sim.pedidos.delete(1000);
    };
    await c.rodarAte((f) => f === "aguardando_importar");
    const lidos = new Set(c.banco.linhas("bling_pedidos").map((l) => Number(l.id)));
    for (const id of c.sim.pedidos.keys()) expect(lidos.has(id), `pedido ${id}`).toBe(true);
  });
});

describe("MP1 · 238 — sumidos", () => {
  it("abaixo de 2%: o 404 sai e o 200 é atualizado", async () => {
    const c = await muitosPedidos(120);
    await importado(c);
    c.sim.pedidos.delete(1005);
    c.sim.alterarPedido(1006, { data: diasAtras(120), total: 11 });
    vencerSumidos(c);
    await c.rodar(4);
    const p = (id: number) => c.banco.linhas("bling_pedidos", (l) => Number(l.id) === id)[0]!;
    expect(p(1005).excluido).toBe(true);
    expect(p(1006)).toMatchObject({ excluido: false, data: diasAtras(120) });
    // O excluído no Bling fica em `orders` como cancelado e deixa de contar.
    expect(c.banco.linhas("orders", (l) => l.external_id === "bling:998877:1005")[0]!.status).toBe("cancelled");
  });
});
