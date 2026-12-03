/**
 * Critério 245 (MP1, D11.1) — a fila da Receita, com a BrasilAPI SIMULADA.
 *
 *   - organização com o interruptor desligado e `crm_b2b` ligado continua tendo a
 *     Receita pela fila; organização com o módulo desligado ou parada fica fora;
 *   - empresa sem CNPJ fica fora da fila;
 *   - 429 volta para `pending` com nova tentativa crescente; `Retry-After` suspende
 *     a fila; 5 recusas seguidas pausam 1 hora e avisam;
 *   - `processing` antigo é recuperado;
 *   - a empresa criada por gente passa à frente;
 *   - nada é sobrescrito, nada vira `null`; os campos cadastrais vêm da Receita;
 *   - as marcações `enr:cnpj-*` saem certas;
 *   - a criação e a importação só marcam `pending`.
 */
import { describe, expect, it, vi } from "vitest";

import type { BrasilApiClient, BrasilApiResult } from "@/lib/brasil-api/client";
import { mapBrasilApiToCompanyFields } from "@/lib/brasil-api/client";
import { BancoFalso } from "@/lib/crm-b2b/banco-falso.test-helper";
import { enrichCompanyFromBrasilApi, esperaDaTentativa } from "@/lib/crm-b2b/enrich";
import { orgsForaDoModuloDeEmpresas, PROCESSANDO_PRESO_MS, rodarFilaDaReceita } from "@/lib/crm-b2b/enrich-fila";

vi.mock("@/lib/i18n/idioma-do-aviso", () => ({
  idiomaDoAviso: async () => "pt-BR",
  preencher: (s: string, v: Record<string, unknown>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? "")),
}));

const ORG = "00000000-0000-4000-8000-0000000000a1";
const OUTRA = "00000000-0000-4000-8000-0000000000b2";
const AGORA = new Date("2026-12-03T15:00:00.000Z");

/** CNPJ numérico com os dígitos verificadores certos (a régua de `normalizeCnpj`). */
function cnpjValido(base12: string): string {
  const d = base12.split("").map(Number);
  const dv = (pesos: number[]) => {
    const s = pesos.reduce((acc, p, i) => acc + p * (d[i] as number), 0) % 11;
    return s < 2 ? 0 : 11 - s;
  };
  d.push(dv([5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]));
  d.push(dv([6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]));
  return d.join("");
}

const CNPJ_A = "11222333000181";
const CNPJ_B = "11444777000161";

function receita(over: Partial<Record<string, unknown>> = {}): BrasilApiResult {
  const data = {
    razao_social: "PADARIA EXEMPLO LTDA",
    nome_fantasia: "PADARIA EXEMPLO",
    descricao_situacao_cadastral: "ATIVA",
    municipio: "SAO PAULO",
    uf: "SP",
    cep: "01310100",
    email: "contador@escritorio.com.br",
    ddd_telefone_1: "1133334444",
    ...over,
  };
  return { ok: true, data, raw: { ...data, qsa: [{ nome_socio: "Fulano" }] } };
}

function clienteQue(...respostas: BrasilApiResult[]): BrasilApiClient & { chamadas: string[] } {
  const chamadas: string[] = [];
  return {
    chamadas,
    async lookupCnpj(cnpj: string) {
      chamadas.push(cnpj);
      return respostas.length > 1 ? (respostas.shift() as BrasilApiResult) : (respostas[0] as BrasilApiResult);
    },
  };
}

function empresa(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: crypto.randomUUID(),
    organization_id: ORG,
    legal_name: "Padaria",
    cnpj: null,
    normalized_cnpj: CNPJ_A,
    phone: null,
    email: null,
    contatos_extras: [],
    enrichment_status: "pending",
    enrichment_retry_at: null,
    enrichment_tentativas: 0,
    created_by: null,
    created_at: "2026-12-01T10:00:00.000Z",
    updated_at: "2026-12-01T10:00:00.000Z",
    ...over,
  };
}

function banco(empresas: Record<string, unknown>[], extra: Record<string, Record<string, unknown>[]> = {}): BancoFalso {
  return new BancoFalso({
    agora: () => AGORA,
    linhas: {
      companies: empresas,
      enriquecimento_instalacao: [{ id: 1, receita_proxima_em: null, receita_recusas_seguidas: 0, receita_pausada_ate: null }],
      platform_config: [{ chave: "MODULO_CRM_B2B", valor: "ligado" }],
      organization_modules: [],
      modulos_instalados: [],
      organizations: [
        { id: ORG, status: "active" },
        { id: OUTRA, status: "active" },
      ],
      company_people: [],
      contacts: [],
      agent_inbox_items: [],
      ...extra,
    },
  });
}

/** Relógio que anda com o `dormir`: 1 consulta por segundo é medida, não confiada. */
function relogio() {
  let t = AGORA.getTime();
  const esperas: number[] = [];
  return {
    agora: () => new Date(t),
    dormir: async (ms: number) => {
      esperas.push(ms);
      t += ms;
    },
    esperas,
  };
}

async function rodar(db: BancoFalso, cliente: BrasilApiClient, prazoMs = 10_000) {
  const fora = await orgsForaDoModuloDeEmpresas(db.cliente);
  expect(fora).not.toBeNull();
  const r = relogio();
  const res = await rodarFilaDaReceita(db.cliente, fora as Set<string>, {
    cliente,
    agora: r.agora,
    dormir: r.dormir,
    prazo: AGORA.getTime() + prazoMs,
  });
  return { ...res, esperas: r.esperas };
}

describe("245 — quem entra na fila da Receita", () => {
  it("o interruptor desligado não tira a Receita: crm_b2b ligado basta (nenhuma config de enriquecimento existe)", async () => {
    const e = empresa();
    const db = banco([e], { enriquecimento_config: [{ organization_id: ORG, ligado: false }] });
    const cli = clienteQue(receita());
    const r = await rodar(db, cli);
    expect(cli.chamadas).toEqual([CNPJ_A]);
    expect(r.consultadas).toBe(1);
    expect(db.tabela("companies")[0]?.enrichment_status).toBe("completed");
  });

  it("empresa sem CNPJ fica fora da fila", async () => {
    const db = banco([empresa({ normalized_cnpj: null })]);
    const cli = clienteQue(receita());
    await rodar(db, cli);
    expect(cli.chamadas).toEqual([]);
    expect(db.tabela("companies")[0]?.enrichment_status).toBe("pending");
  });

  it("módulo desligado na instalação: ninguém; desligado numa organização ou organização parada: ela fica fora", async () => {
    const semModulo = banco([empresa()]);
    semModulo.tabela("platform_config")[0]!.valor = "desligado";
    expect(await orgsForaDoModuloDeEmpresas(semModulo.cliente)).toBeNull();

    const db = banco(
      [empresa({ organization_id: OUTRA, normalized_cnpj: CNPJ_B }), empresa()],
      { organization_modules: [{ organization_id: OUTRA, modulo: "crm_b2b", estado: "desligado" }] },
    );
    const cli = clienteQue(receita());
    await rodar(db, cli);
    expect(cli.chamadas).toEqual([CNPJ_A]);

    const parada = banco([empresa({ organization_id: OUTRA, normalized_cnpj: CNPJ_B })]);
    parada.tabela("organizations")[1]!.status = "suspended";
    const cli2 = clienteQue(receita());
    await rodar(parada, cli2);
    expect(cli2.chamadas).toEqual([]);
  });

  it("a empresa criada por gente passa à frente da importada, mesmo sendo mais nova", async () => {
    const importada = empresa({ created_at: "2026-11-01T00:00:00.000Z" });
    const manual = empresa({ normalized_cnpj: CNPJ_B, created_by: "u-1", created_at: "2026-12-02T00:00:00.000Z" });
    const db = banco([importada, manual]);
    const cli = clienteQue(receita());
    await rodar(db, cli);
    expect(cli.chamadas).toEqual([CNPJ_B, CNPJ_A]);
  });

  it("1 consulta por segundo", async () => {
    const db = banco([empresa(), empresa({ normalized_cnpj: CNPJ_B }), empresa({ normalized_cnpj: cnpjValido("115556660001") })]);
    const r = await rodar(db, clienteQue(receita()));
    expect(r.consultadas).toBe(3);
    expect(r.esperas).toEqual([1000, 1000]);
  });

  it("processing há mais de 10 minutos volta para pending e é consultada; processing recente fica", async () => {
    const velha = empresa({ enrichment_status: "processing", updated_at: new Date(AGORA.getTime() - PROCESSANDO_PRESO_MS - 1000).toISOString() });
    const recente = empresa({ normalized_cnpj: CNPJ_B, enrichment_status: "processing", updated_at: new Date(AGORA.getTime() - 60_000).toISOString() });
    const db = banco([velha, recente]);
    const cli = clienteQue(receita());
    const r = await rodar(db, cli);
    expect(r.recuperadas).toBe(1);
    expect(cli.chamadas).toEqual([CNPJ_A]);
    expect(db.tabela("companies")[1]?.enrichment_status).toBe("processing");
  });
});

describe("245 — erros", () => {
  it("429 volta para pending com nova tentativa que cresce; a fila não pega de novo antes da hora", async () => {
    const e = empresa();
    const db = banco([e]);
    const cli = clienteQue({ ok: false, code: "upstream_error", message: "429", status: 429 });
    await rodar(db, cli);
    const linha = db.tabela("companies")[0]!;
    expect(linha.enrichment_status).toBe("pending");
    expect(linha.enrichment_tentativas).toBe(1);
    expect(linha.enrichment_retry_at).toBe(new Date(AGORA.getTime() + 60_000).toISOString());
    expect(cli.chamadas).toHaveLength(1);
    expect(esperaDaTentativa(2)).toBe(120);
    expect(esperaDaTentativa(30)).toBe(24 * 3600);
    // A segunda falha espera mais que a primeira.
    linha.enrichment_retry_at = null;
    await rodar(db, cli);
    expect(db.tabela("companies")[0]?.enrichment_tentativas).toBe(2);
    expect(db.tabela("companies")[0]?.enrichment_retry_at).toBe(new Date(AGORA.getTime() + 120_000).toISOString());
  });

  it("Retry-After suspende a fila da instalação pelo prazo dado", async () => {
    const db = banco([empresa(), empresa({ normalized_cnpj: CNPJ_B })]);
    const cli = clienteQue({ ok: false, code: "upstream_error", message: "429", status: 429, retryAfterSec: 300 });
    await rodar(db, cli);
    expect(cli.chamadas).toHaveLength(1);
    const inst = db.tabela("enriquecimento_instalacao")[0]!;
    expect(inst.receita_proxima_em).toBe(new Date(AGORA.getTime() + 300_000).toISOString());
    expect(db.tabela("companies")[0]?.enrichment_retry_at).toBe(new Date(AGORA.getTime() + 300_000).toISOString());
    // Rodada seguinte, ainda dentro do prazo: nenhuma consulta.
    await rodar(db, cli);
    expect(cli.chamadas).toHaveLength(1);
  });

  it("404 e CNPJ inválido são definitivos: failed", async () => {
    const db = banco([empresa(), empresa({ normalized_cnpj: CNPJ_B })]);
    const cli = clienteQue(
      { ok: false, code: "not_found", message: "não achou", status: 404 },
      { ok: false, code: "invalid_cnpj", message: "inválido" },
    );
    await rodar(db, cli);
    expect(db.tabela("companies").map((c) => c.enrichment_status)).toEqual(["failed", "failed"]);
    expect(db.tabela("companies").map((c) => c.enrichment_retry_at)).toEqual([null, null]);
  });

  it("5 recusas seguidas pausam a fila por 1 hora e avisam a organização que tem empresa esperando", async () => {
    const empresas = Array.from({ length: 7 }, (_, i) => empresa({ normalized_cnpj: cnpjValido(`22333444${String(i).padStart(4, "0")}`) }));
    const db = banco(empresas);
    const cli = clienteQue({ ok: false, code: "upstream_error", message: "429", status: 429 });
    const r = await rodar(db, cli);
    expect(cli.chamadas).toHaveLength(5);
    expect(r.pausada).toBe(true);
    // 5 consultas a 1 por segundo: a pausa conta da quinta (4 s depois da primeira).
    expect(db.tabela("enriquecimento_instalacao")[0]?.receita_pausada_ate).toBe(new Date(AGORA.getTime() + 4000 + 3600_000).toISOString());
    const avisos = db.tabela("agent_inbox_items");
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toMatchObject({ organization_id: ORG, kind: "enriquecimento_aviso", status: "open" });
    expect(String(avisos[0]?.title)).toMatch(/fila da Receita parou/);
    // Pausada: a rodada seguinte não consulta.
    for (const e of db.tabela("companies")) e.enrichment_retry_at = null;
    const r2 = await rodar(db, cli);
    expect(r2.pausada).toBe(true);
    expect(cli.chamadas).toHaveLength(5);
  });

  it("timeout e 5xx são transitórios mas não contam como recusa", async () => {
    const empresas = Array.from({ length: 6 }, (_, i) => empresa({ normalized_cnpj: cnpjValido(`22333444${String(i).padStart(4, "0")}`) }));
    const db = banco(empresas);
    const cli = clienteQue({ ok: false, code: "timeout", message: "tempo" });
    const r = await rodar(db, cli);
    expect(r.pausada).toBe(false);
    expect(cli.chamadas).toHaveLength(6);
    expect(db.tabela("companies").every((c) => c.enrichment_status === "pending")).toBe(true);
  });
});

describe("245 — nada é sobrescrito", () => {
  it("phone e email preenchidos ficam; os da Receita vão para contatos_extras; cadastrais vêm da Receita; sócios saem", async () => {
    const e = empresa({ phone: "+5511987650000", email: "contato@padaria.com.br", legal_name: "nome digitado" });
    const db = banco([e]);
    await enrichCompanyFromBrasilApi(db.cliente, { organizationId: ORG, companyId: e.id as string, cliente: clienteQue(receita()), agora: () => AGORA });
    const linha = db.tabela("companies")[0]!;
    expect(linha.phone).toBe("+5511987650000");
    expect(linha.email).toBe("contato@padaria.com.br");
    expect(linha.legal_name).toBe("PADARIA EXEMPLO LTDA");
    expect(linha.city).toBe("SAO PAULO");
    expect((linha.brasilapi_raw as Record<string, unknown>).qsa).toBeUndefined();
    expect(linha.contatos_extras).toEqual([
      { tipo: "fixo", valor: "+551133334444", origem: "receita", encontrado_em: AGORA.toISOString() },
      { tipo: "email", valor: "contador@escritorio.com.br", origem: "receita", encontrado_em: AGORA.toISOString() },
    ]);
  });

  it("vazios recebem da Receita; Receita sem e-mail nem telefone não grava null por cima", async () => {
    const vazia = empresa();
    const cheia = empresa({ normalized_cnpj: CNPJ_B, phone: "1140028922", email: "a@b.com.br" });
    const db = banco([vazia, cheia]);
    await enrichCompanyFromBrasilApi(db.cliente, { organizationId: ORG, companyId: vazia.id as string, cliente: clienteQue(receita()), agora: () => AGORA });
    expect(db.tabela("companies")[0]).toMatchObject({ phone: "1133334444", email: "contador@escritorio.com.br" });

    await enrichCompanyFromBrasilApi(db.cliente, {
      organizationId: ORG,
      companyId: cheia.id as string,
      cliente: clienteQue(receita({ email: null, ddd_telefone_1: "" })),
      agora: () => AGORA,
    });
    expect(db.tabela("companies")[1]).toMatchObject({ phone: "1140028922", email: "a@b.com.br", contatos_extras: [] });
  });

  it("mapBrasilApiToCompanyFields não devolve email/phone vazios (nunca null por cima)", () => {
    const campos = mapBrasilApiToCompanyFields({ razao_social: "X", email: null, ddd_telefone_1: "  " });
    expect("email" in campos).toBe(false);
    expect("phone" in campos).toBe(false);
    expect(mapBrasilApiToCompanyFields({ razao_social: "X", email: "a@b.com", ddd_telefone_1: "11999998888" })).toMatchObject({
      email: "a@b.com",
      phone: "11999998888",
    });
  });

  it("contatos_extras não repete e não apaga o que já havia", async () => {
    const antigo = { tipo: "site", valor: "https://padaria.com.br", origem: "maps", encontrado_em: "2026-11-01T00:00:00.000Z" };
    const repetido = { tipo: "fixo", valor: "+551133334444", origem: "maps", encontrado_em: "2026-11-01T00:00:00.000Z" };
    const e = empresa({ contatos_extras: [antigo, repetido] });
    const db = banco([e]);
    await enrichCompanyFromBrasilApi(db.cliente, { organizationId: ORG, companyId: e.id as string, cliente: clienteQue(receita()), agora: () => AGORA });
    expect(db.tabela("companies")[0]?.contatos_extras).toEqual([
      antigo,
      repetido,
      { tipo: "email", valor: "contador@escritorio.com.br", origem: "receita", encontrado_em: AGORA.toISOString() },
    ]);
  });
});

describe("245 — marcações enr:cnpj-*", () => {
  it("ATIVA marca enr:cnpj-ativo no contato principal; outra situação troca para enr:cnpj-inativo", async () => {
    const e = empresa();
    const contato = { id: "c-1", organization_id: ORG, company_id: e.id, person_id: null, tags: ["cliente"], is_anonymized: false, is_merged_into: null, created_at: "2026-01-01" };
    const db = banco([e], { contacts: [contato] });
    await enrichCompanyFromBrasilApi(db.cliente, { organizationId: ORG, companyId: e.id as string, cliente: clienteQue(receita()), agora: () => AGORA });
    expect(db.tabela("contacts")[0]?.tags).toEqual(["cliente", "enr:cnpj-ativo"]);

    await enrichCompanyFromBrasilApi(db.cliente, {
      organizationId: ORG,
      companyId: e.id as string,
      cliente: clienteQue(receita({ descricao_situacao_cadastral: "BAIXADA" })),
      agora: () => AGORA,
    });
    expect(db.tabela("contacts")[0]?.tags).toEqual(["cliente", "enr:cnpj-inativo"]);
  });

  it("o principal é o decisor marcado em company_people, antes da ficha mais antiga por company_id", async () => {
    const e = empresa();
    const db = banco([e], {
      company_people: [{ organization_id: ORG, company_id: e.id, person_id: "p-9", is_primary: true }],
      contacts: [
        { id: "antiga", organization_id: ORG, company_id: e.id, tags: [], is_anonymized: false, is_merged_into: null, created_at: "2020-01-01" },
        { id: "decisor", organization_id: ORG, person_id: "p-9", tags: [], is_anonymized: false, is_merged_into: null, created_at: "2026-01-01" },
      ],
    });
    await enrichCompanyFromBrasilApi(db.cliente, { organizationId: ORG, companyId: e.id as string, cliente: clienteQue(receita()), agora: () => AGORA });
    expect(db.tabela("contacts").map((c) => c.tags)).toEqual([[], ["enr:cnpj-ativo"]]);
  });
});
