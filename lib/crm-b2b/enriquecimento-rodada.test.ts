/**
 * Critério 245, primeiro ponto (MP1, D11) — o interruptor controla SÓ o Maps e o
 * site; a Receita roda pela fila para toda organização com `crm_b2b` ligado.
 * BrasilAPI, Google e sites SIMULADOS: nenhuma chamada de rede, nenhuma chave real.
 */
import { describe, expect, it, vi } from "vitest";

import type { BrasilApiClient } from "@/lib/brasil-api/client";
import { BancoFalso } from "@/lib/crm-b2b/banco-falso.test-helper";
import type { ClienteDoPlaces } from "@/lib/crm-b2b/enrich-maps";
import type { LeitorDeSite } from "@/lib/crm-b2b/enrich-site-contatos";
import { rodarEnriquecimento } from "@/lib/crm-b2b/enriquecimento-rodada";

vi.mock("@/lib/i18n/idioma-do-aviso", () => ({
  idiomaDoAviso: async () => "pt-BR",
  preencher: (s: string, v: Record<string, unknown>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? "")),
}));

const DESLIGADA = "00000000-0000-4000-8000-00000000000a";
const LIGADA = "00000000-0000-4000-8000-00000000000b";
const PARADA = "00000000-0000-4000-8000-00000000000c";
const AGORA = new Date("2026-12-03T15:00:00.000Z");
const CNPJ = "11222333000181";

function brasilApi() {
  const chamadas: string[] = [];
  const cliente: BrasilApiClient = {
    async lookupCnpj(cnpj: string) {
      chamadas.push(cnpj);
      const data = { razao_social: "PADARIA LTDA", nome_fantasia: "PADARIA", descricao_situacao_cadastral: "ATIVA", municipio: "SAO PAULO", uf: "SP", cep: "01310100" };
      return { ok: true, data, raw: data };
    },
  };
  return { cliente, chamadas };
}

function google() {
  const chamadas: string[] = [];
  const places: ClienteDoPlaces = {
    async buscar(_chave, consulta) {
      chamadas.push(consulta);
      return { ok: true, dados: [] };
    },
    async detalhar(_chave, id) {
      chamadas.push(id);
      return { ok: true, dados: { website: null, telefone: null } };
    },
  };
  return { places, chamadas };
}

function sites() {
  const chamadas: string[] = [];
  const leitor: LeitorDeSite = {
    async ler(url) {
      chamadas.push(url);
      return { ok: true, finalUrl: url, status: 200, html: "<p>nada</p>" };
    },
  };
  return { leitor, chamadas };
}

function empresa(org: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: crypto.randomUUID(),
    organization_id: org,
    legal_name: "PADARIA LTDA",
    trade_name: "PADARIA",
    city: "SAO PAULO",
    state: "SP",
    zip_code: "01310100",
    normalized_cnpj: CNPJ,
    phone: null,
    email: null,
    website: null,
    place_id: null,
    maps_estado: null,
    maps_consultado_em: null,
    site_consultado_em: null,
    contatos_extras: [],
    brasilapi_raw: { opcao_pelo_mei: false, codigo_natureza_juridica: "2062" },
    enrichment_status: "pending",
    enrichment_retry_at: null,
    enrichment_tentativas: 0,
    created_by: null,
    created_at: "2026-12-01T10:00:00.000Z",
    updated_at: "2026-12-01T10:00:00.000Z",
    ...over,
  };
}

function banco(empresas: Record<string, unknown>[], moduloDaInstalacao = "ligado"): BancoFalso {
  return new BancoFalso({
    agora: () => AGORA,
    linhas: {
      companies: empresas,
      enriquecimento_instalacao: [{ id: 1, receita_proxima_em: null, receita_recusas_seguidas: 0, receita_pausada_ate: null }],
      enriquecimento_config: [
        { organization_id: DESLIGADA, ligado: false, teto_text_search: 4500, teto_details: 900, maps_ultimo_erro: null },
        { organization_id: LIGADA, ligado: true, teto_text_search: 4500, teto_details: 900, maps_ultimo_erro: null },
        { organization_id: PARADA, ligado: true, teto_text_search: 4500, teto_details: 900, maps_ultimo_erro: null },
      ],
      enriquecimento_uso: [],
      platform_config: [{ chave: "MODULO_CRM_B2B", valor: moduloDaInstalacao }],
      organization_modules: [],
      modulos_instalados: [],
      organizations: [
        { id: DESLIGADA, status: "active" },
        { id: LIGADA, status: "active" },
        { id: PARADA, status: "suspended" },
      ],
      company_people: [],
      contacts: [],
      contact_phones: [],
      agent_inbox_items: [],
    },
  });
}

async function rodar(db: BancoFalso) {
  const b = brasilApi();
  const g = google();
  const s = sites();
  const r = await rodarEnriquecimento(db.cliente, AGORA, {
    cliente: b.cliente,
    places: g.places,
    leitor: s.leitor,
    chave: async () => "chave-de-teste-nao-real",
    dormir: async () => undefined,
    agora: () => AGORA,
  });
  return { r, receita: b.chamadas, google: g.chamadas, sites: s.chamadas };
}

describe("a rodada do enriquecimento (critério 245)", () => {
  it("interruptor desligado: a Receita roda pela fila, o Maps e o site não são consultados", async () => {
    const pendente = empresa(DESLIGADA);
    const pronta = empresa(DESLIGADA, { enrichment_status: "completed", normalized_cnpj: "11444777000161", website: "https://padaria.test" });
    const db = banco([pendente, pronta]);
    const { r, receita, google: g, sites: s } = await rodar(db);
    expect(receita).toEqual([CNPJ]);
    expect(db.tabela("companies").find((c) => c.id === pendente.id)!.enrichment_status).toBe("completed");
    expect(g).toEqual([]);
    expect(s).toEqual([]);
    expect(r.organizacoes.map((o) => o.orgId)).toEqual([LIGADA]); // a ligada, sem empresa na fila
  });

  it("interruptor ligado: depois da Receita, o Maps e o site rodam para a organização", async () => {
    const db = banco([
      empresa(LIGADA, { enrichment_status: "completed", website: "https://padaria.test" }),
    ]);
    const { r, google: g, sites: s } = await rodar(db);
    expect(g.length).toBeGreaterThan(0);
    expect(s).toEqual(["https://padaria.test/robots.txt", "https://padaria.test/"]);
    expect(r.organizacoes.map((o) => o.orgId)).toEqual([LIGADA]);
  });

  it("organização parada fica fora de tudo, mesmo com o interruptor ligado", async () => {
    const db = banco([
      empresa(PARADA),
      empresa(PARADA, { enrichment_status: "completed", normalized_cnpj: "11444777000161", website: "https://parada.test" }),
    ]);
    const { r, receita, google: g, sites: s } = await rodar(db);
    expect(receita).toEqual([]);
    expect(g).toEqual([]);
    expect(s).toEqual([]);
    expect(r.organizacoes.map((o) => o.orgId)).not.toContain(PARADA);
  });

  it("módulo de empresas desligado na instalação: ninguém é consultado", async () => {
    const db = banco([empresa(DESLIGADA), empresa(LIGADA, { enrichment_status: "completed", website: "https://padaria.test" })], "desligado");
    const { r, receita, google: g, sites: s } = await rodar(db);
    expect(r.receita).toBeNull();
    expect(receita).toEqual([]);
    expect(g).toEqual([]);
    expect(s).toEqual([]);
  });
});
