/**
 * Critério 246 (MP1, D11.2) — Google Maps, com o Google SIMULADO (nenhuma chamada
 * de rede, nenhuma chave real).
 *
 *   - aceite pelo CEP; outro município fica sem correspondência;
 *   - `duplicado`; o MEI (pelos dois campos) não é consultado;
 *   - os tetos por SKU; 180 dias;
 *   - grava site e telefone (decisão da D11.2) e todo achado em contatos_extras;
 *   - a chave sem a Places API (New) habilitada vira motivo na configuração.
 */
import { describe, expect, it, vi } from "vitest";

import { BancoFalso } from "@/lib/crm-b2b/banco-falso.test-helper";
import type { ClienteDoPlaces, ConfigDoEnriquecimento } from "@/lib/crm-b2b/enrich-maps";
import {
  aceitarLugar,
  jaroWinkler,
  nomeComparavel,
  nomeDaBusca,
  rodarMapsDaOrganizacao,
} from "@/lib/crm-b2b/enrich-maps";
import type { LugarDoMaps } from "@/lib/mapas/places";
import { CAMPOS_DO_DETAILS, CAMPOS_DO_TEXT_SEARCH, detalharNoMaps, buscarNoMaps, motivoDoErroDoPlaces } from "@/lib/mapas/places";

vi.mock("@/lib/i18n/idioma-do-aviso", () => ({
  idiomaDoAviso: async () => "pt-BR",
  preencher: (s: string, v: Record<string, unknown>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? "")),
}));

const ORG = "00000000-0000-4000-8000-0000000000a1";
const AGORA = new Date("2026-12-03T15:00:00.000Z");
const CHAVE_FALSA = "chave-de-teste-nao-real";

function lugar(over: Partial<LugarDoMaps> & { municipio?: string; uf?: string; cep?: string; nome?: string } = {}): LugarDoMaps {
  const { municipio = "São Paulo", uf = "SP", cep = "01310-100", nome = "Padaria Exemplo", ...resto } = over;
  return {
    id: "ChIJ_lugar_exemplo_1",
    displayName: { text: nome },
    googleMapsUri: "https://maps.google.com/?cid=123",
    addressComponents: [
      { longText: municipio, shortText: municipio, types: ["administrative_area_level_2", "political"] },
      { longText: "São Paulo", shortText: uf, types: ["administrative_area_level_1", "political"] },
      { longText: cep, shortText: cep, types: ["postal_code"] },
    ],
    ...resto,
  };
}

function google(lugares: LugarDoMaps[], detalhes = { website: "https://padariaexemplo.com.br/", telefone: "(11) 98765-4321" }) {
  const buscas: string[] = [];
  const detalhados: string[] = [];
  const cliente: ClienteDoPlaces = {
    async buscar(chave, consulta) {
      expect(chave).toBe(CHAVE_FALSA);
      buscas.push(consulta);
      return { ok: true, dados: lugares };
    },
    async detalhar(_chave, placeId) {
      detalhados.push(placeId);
      return { ok: true, dados: detalhes };
    },
  };
  return { cliente, buscas, detalhados };
}

function empresa(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: crypto.randomUUID(),
    organization_id: ORG,
    legal_name: "PADARIA EXEMPLO LTDA",
    trade_name: "PADARIA EXEMPLO",
    city: "SAO PAULO",
    state: "SP",
    zip_code: "01310100",
    phone: "1133334444",
    email: null,
    website: null,
    place_id: null,
    maps_estado: null,
    maps_consultado_em: null,
    contatos_extras: [],
    brasilapi_raw: { ddd_telefone_1: "1133334444", opcao_pelo_mei: false, codigo_natureza_juridica: 2062 },
    enrichment_status: "completed",
    created_at: "2026-12-01T10:00:00.000Z",
    ...over,
  };
}

function cfg(over: Partial<ConfigDoEnriquecimento> = {}): ConfigDoEnriquecimento {
  return { organization_id: ORG, ligado: true, teto_text_search: 4500, teto_details: 900, maps_ultimo_erro: null, ...over };
}

function banco(empresas: Record<string, unknown>[], extra: Record<string, Record<string, unknown>[]> = {}) {
  return new BancoFalso({
    agora: () => AGORA,
    linhas: {
      companies: empresas,
      enriquecimento_config: [{ organization_id: ORG, ligado: true }],
      enriquecimento_uso: [],
      company_people: [],
      contacts: [],
      contact_phones: [],
      agent_inbox_items: [],
      ...extra,
    },
  });
}

async function rodar(db: BancoFalso, places: ClienteDoPlaces, config = cfg()) {
  return rodarMapsDaOrganizacao(db.cliente, config, {
    places,
    agora: () => AGORA,
    chave: async () => CHAVE_FALSA,
    prazo: AGORA.getTime() + 60_000,
  });
}

describe("nome e similaridade", () => {
  it("Jaro-Winkler clássico e os sufixos societários fora", () => {
    expect(jaroWinkler("MARTHA", "MARHTA")).toBeCloseTo(0.961, 3);
    expect(jaroWinkler("DWAYNE", "DUANE")).toBeCloseTo(0.84, 2);
    expect(nomeComparavel("Padaria Exemplo Comércio e Serviços LTDA - ME")).toBe("PADARIA EXEMPLO E");
    expect(nomeComparavel("Acme S/A")).toBe("ACME");
    expect(nomeDaBusca("", "JOAO DA SILVA 12345678900")).toBe("JOAO DA SILVA");
    expect(nomeDaBusca("Fantasia", "Razão")).toBe("Fantasia");
  });

  it("aceite: município E UF iguais, e CEP igual OU nome parecido", () => {
    const alvo = { nome: "PADARIA EXEMPLO", municipio: "SAO PAULO", uf: "SP", cep: "01310100" };
    expect(aceitarLugar(lugar({ nome: "Outro nome qualquer" }), alvo)).toBe(true); // pelo CEP
    expect(aceitarLugar(lugar({ cep: "04000-000", nome: "Padaria Exemplo" }), alvo)).toBe(true); // pelo nome
    expect(aceitarLugar(lugar({ cep: "04000-000", nome: "Mecânica Zé" }), alvo)).toBe(false);
    expect(aceitarLugar(lugar({ municipio: "Guarulhos" }), alvo)).toBe(false); // CEP igual não salva outro município
    expect(aceitarLugar(lugar({ uf: "RJ" }), alvo)).toBe(false);
  });
});

describe("246 — Maps com o Google simulado", () => {
  it("aceite pelo CEP: grava place_id, maps_url, site e telefone; tudo também em contatos_extras", async () => {
    const e = empresa();
    const db = banco([e], {
      contacts: [{ id: "c1", organization_id: ORG, company_id: e.id, phone_number: "+5511900001111", tags: [], is_anonymized: false, is_merged_into: null, created_at: "2026-01-01" }],
    });
    const g = google([lugar({ nome: "Nome que o Google inventou" })]);
    const r = await rodar(db, g.cliente);
    expect(r.map((x) => x.estado)).toEqual(["ok"]);
    expect(g.buscas).toEqual(["PADARIA EXEMPLO SAO PAULO SP"]);
    const linha = db.tabela("companies")[0]!;
    expect(linha).toMatchObject({
      maps_estado: "ok",
      place_id: "ChIJ_lugar_exemplo_1",
      maps_url: "https://maps.google.com/?cid=123",
      website: "https://padariaexemplo.com.br",
      // O telefone da empresa era o da Receita (do contador): o do Maps o substitui.
      phone: "+5511987654321",
      maps_consultado_em: AGORA.toISOString(),
    });
    expect(linha.contatos_extras).toEqual([
      { tipo: "site", valor: "https://padariaexemplo.com.br", origem: "maps", encontrado_em: AGORA.toISOString() },
      { tipo: "celular", valor: "+5511987654321", origem: "maps", encontrado_em: AGORA.toISOString() },
    ]);
    expect(db.tabela("contacts")[0]?.tags).toEqual(["enr:com-site"]);
    expect(db.tabela("enriquecimento_uso").map((u) => [u.sku, u.quantidade])).toEqual([
      ["text_search_pro", 1],
      ["place_details_enterprise", 1],
    ]);
  });

  it("telefone e site digitados por gente não são trocados", async () => {
    const e = empresa({ phone: "(11) 4000-1234", website: "https://site-certo.com.br" });
    const db = banco([e]);
    await rodar(db, google([lugar()]).cliente);
    expect(db.tabela("companies")[0]).toMatchObject({ phone: "(11) 4000-1234", website: "https://site-certo.com.br", maps_estado: "ok" });
  });

  it("outro município: sem_correspondencia, enr:no-maps, sem Details; só volta depois de 180 dias", async () => {
    const e = empresa();
    const db = banco([e], {
      contacts: [{ id: "c1", organization_id: ORG, company_id: e.id, tags: [], is_anonymized: false, is_merged_into: null, created_at: "2026-01-01" }],
    });
    const g = google([lugar({ municipio: "Campinas" })]);
    await rodar(db, g.cliente);
    expect(db.tabela("companies")[0]).toMatchObject({ maps_estado: "sem_correspondencia", place_id: null, website: null });
    expect(g.detalhados).toEqual([]);
    expect(db.tabela("contacts")[0]?.tags).toEqual(["enr:no-maps"]);

    // 179 dias depois: fora da fila. 181 dias: volta.
    db.tabela("companies")[0]!.maps_consultado_em = new Date(AGORA.getTime() - 179 * 86400_000).toISOString();
    await rodar(db, g.cliente);
    expect(g.buscas).toHaveLength(1);
    db.tabela("companies")[0]!.maps_consultado_em = new Date(AGORA.getTime() - 181 * 86400_000).toISOString();
    await rodar(db, g.cliente);
    expect(g.buscas).toHaveLength(2);
  });

  it("place_id de outra empresa: duplicado, e nada mais muda", async () => {
    const dona = empresa({ place_id: "ChIJ_lugar_exemplo_1", maps_estado: "ok" });
    const e = empresa({ trade_name: "PADARIA EXEMPLO FILIAL" });
    const db = banco([dona, e]);
    const g = google([lugar()]);
    await rodar(db, g.cliente);
    expect(db.tabela("companies")[1]).toMatchObject({ maps_estado: "duplicado", place_id: null, website: null, phone: "1133334444", contatos_extras: [] });
    expect(g.detalhados).toEqual([]);
  });

  it("MEI não é consultado — nem por opcao_pelo_mei, nem pela natureza jurídica 2135", async () => {
    const db = banco([
      empresa({ brasilapi_raw: { opcao_pelo_mei: true } }),
      empresa({ brasilapi_raw: { opcao_pelo_mei: false, codigo_natureza_juridica: 2135 } }),
      empresa({ brasilapi_raw: { opcao_pelo_mei: null, codigo_natureza_juridica: "2135" } }),
    ]);
    const g = google([lugar()]);
    const r = await rodar(db, g.cliente);
    expect(r).toEqual([]);
    expect(g.buscas).toEqual([]);
  });

  it("sem município e UF na empresa, usa o endereço do contato principal", async () => {
    const e = empresa({ city: null, state: null, zip_code: null });
    const db = banco([e], {
      contacts: [{ id: "c1", organization_id: ORG, company_id: e.id, city: "Campinas", state: "SP", zip_code: "13010-000", tags: [], is_anonymized: false, is_merged_into: null, created_at: "2026-01-01" }],
    });
    const g = google([lugar({ municipio: "Campinas", cep: "13010-000" })]);
    await rodar(db, g.cliente);
    expect(g.buscas).toEqual(["PADARIA EXEMPLO Campinas SP"]);
    expect(db.tabela("companies")[0]?.maps_estado).toBe("ok");
  });

  it("tetos por SKU: a busca para no teto do Text Search e avisa; a consulta sem correspondência conta", async () => {
    const db = banco([empresa(), empresa(), empresa()]);
    const g = google([lugar({ municipio: "Campinas" })]);
    const r = await rodar(db, g.cliente, cfg({ teto_text_search: 2 }));
    expect(g.buscas).toHaveLength(2);
    expect(r.map((x) => x.estado)).toEqual(["sem_correspondencia", "sem_correspondencia", "teto"]);
    expect(db.tabela("agent_inbox_items")).toHaveLength(1);
    expect(String(db.tabela("agent_inbox_items")[0]?.title)).toMatch(/buscas no Google Maps/);
    // Rodada seguinte: nem começa.
    await rodar(db, g.cliente, cfg({ teto_text_search: 2 }));
    expect(g.buscas).toHaveLength(2);
  });

  it("teto do Details: a busca do aceito não vira detalhe; a empresa espera", async () => {
    const db = banco([empresa(), empresa()]);
    const g = google([lugar()]);
    let n = 0;
    const umLugarPorEmpresa: ClienteDoPlaces = {
      buscar: async (chave, consulta) => {
        await g.cliente.buscar(chave, consulta);
        n += 1;
        return { ok: true, dados: [lugar({ id: `ChIJ_lugar_exemplo_${n}` })] };
      },
      detalhar: g.cliente.detalhar,
    };
    const r = await rodar(db, umLugarPorEmpresa, cfg({ teto_details: 1 }));
    expect(g.buscas).toHaveLength(2);
    expect(g.detalhados).toHaveLength(1);
    expect(r.map((x) => x.estado)).toEqual(["ok", "teto"]);
    expect(db.tabela("companies")[1]?.maps_estado).toBeNull();
    expect(String(db.tabela("agent_inbox_items")[0]?.title)).toMatch(/detalhes no Google Maps/);
  });

  it("Places API (New) não habilitada: a empresa não muda e a configuração guarda o motivo", async () => {
    const db = banco([empresa()]);
    const recusa: ClienteDoPlaces = {
      buscar: async () => ({ ok: false, motivo: "api_desativada", detalhe: "Places API (New) has not been used in project 1" }),
      detalhar: async () => {
        throw new Error("não deveria detalhar");
      },
    };
    const r = await rodar(db, recusa);
    expect(r.map((x) => x.estado)).toEqual(["recusado"]);
    expect(db.tabela("companies")[0]?.maps_estado).toBeNull();
    expect(db.tabela("enriquecimento_config")[0]).toMatchObject({ maps_ultimo_erro: "api_desativada" });
  });
});

describe("o cliente HTTP do Places (New)", () => {
  it("chave no cabeçalho, nunca na URL; field masks e parâmetros da especificação", async () => {
    const pedidos: Array<{ url: string; init: RequestInit }> = [];
    const fetchFalso = (async (url: string, init: RequestInit) => {
      pedidos.push({ url, init });
      if (url.includes("searchText")) return new Response(JSON.stringify({ places: [lugar(), { id: "x" }] }), { status: 200 });
      return new Response(JSON.stringify({ websiteUri: "https://a.com.br", nationalPhoneNumber: "(11) 3333-4444" }), { status: 200 });
    }) as unknown as typeof fetch;
    const busca = await buscarNoMaps(CHAVE_FALSA, "Padaria SP", { fetchImpl: fetchFalso });
    expect(busca.ok && busca.dados.map((l) => l.id)).toEqual(["ChIJ_lugar_exemplo_1"]);
    const det = await detalharNoMaps(CHAVE_FALSA, "ChIJ_lugar_exemplo_1", { fetchImpl: fetchFalso });
    expect(det).toEqual({ ok: true, dados: { website: "https://a.com.br", telefone: "(11) 3333-4444" } });
    for (const p of pedidos) {
      expect(p.url).not.toContain(CHAVE_FALSA);
      expect((p.init.headers as Record<string, string>)["X-Goog-Api-Key"]).toBe(CHAVE_FALSA);
    }
    expect((pedidos[0]!.init.headers as Record<string, string>)["X-Goog-FieldMask"]).toBe(CAMPOS_DO_TEXT_SEARCH);
    expect(JSON.parse(String(pedidos[0]!.init.body))).toEqual({ textQuery: "Padaria SP", pageSize: 5, regionCode: "br", languageCode: "pt-BR" });
    expect(pedidos[1]!.url).toBe("https://places.googleapis.com/v1/places/ChIJ_lugar_exemplo_1");
    expect((pedidos[1]!.init.headers as Record<string, string>)["X-Goog-FieldMask"]).toBe(CAMPOS_DO_DETAILS);
  });

  it("lê o motivo da recusa do Google", () => {
    expect(
      motivoDoErroDoPlaces(403, {
        error: { status: "PERMISSION_DENIED", message: "Places API (New) has not been used in project 1 before or it is disabled.", details: [{ reason: "SERVICE_DISABLED" }] },
      }).motivo,
    ).toBe("api_desativada");
    expect(motivoDoErroDoPlaces(400, { error: { status: "INVALID_ARGUMENT", message: "API key not valid.", details: [{ reason: "API_KEY_INVALID" }] } }).motivo).toBe(
      "chave_recusada",
    );
    expect(motivoDoErroDoPlaces(403, { error: { details: [{ reason: "API_KEY_SERVICE_BLOCKED" }] } }).motivo).toBe("chave_recusada");
    expect(motivoDoErroDoPlaces(429, { error: { status: "RESOURCE_EXHAUSTED" } }).motivo).toBe("cota");
    expect(motivoDoErroDoPlaces(503, null).motivo).toBe("rede");
  });

  it("place_id fora da forma não vira URL", async () => {
    const fetchFalso = vi.fn();
    const r = await detalharNoMaps(CHAVE_FALSA, "../../etc/passwd", { fetchImpl: fetchFalso as unknown as typeof fetch });
    expect(r.ok).toBe(false);
    expect(fetchFalso).not.toHaveBeenCalled();
  });
});
