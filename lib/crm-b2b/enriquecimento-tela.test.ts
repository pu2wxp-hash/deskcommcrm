/**
 * Critério 249 (MP1, D11.5 e D12) — o que a tela de Empresas lê e grava.
 *
 *   - o painel traz o interruptor, a chave (só o estado), os tetos, o uso e as filas;
 *   - "Places API (New) não habilitada" vira uma frase que diz o que fazer;
 *   - gravar o interruptor faz upsert por organização;
 *   - copiar para a ficha: só item que está na lista da empresa, só contato ligado
 *     à empresa, sem sobrescrever e-mail, telefone extra quando a ficha já tem um,
 *     e número de outra ficha recusado com 409;
 *   - a ficha da empresa lista também os contatos ligados por `company_id`.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));

import { BancoFalso, recusarNumeroDeOutraFicha } from "@/lib/crm-b2b/banco-falso.test-helper";
import { getCompanyHandler } from "@/lib/crm-b2b/companies-handler";
import {
  configDoEnriquecimentoSchema,
  copiarContatoExtraParaFicha,
  gravarConfigDoEnriquecimento,
  lerPainelDoEnriquecimento,
} from "@/lib/crm-b2b/enriquecimento-tela";

const ORG = "00000000-0000-4000-8000-0000000000a1";
const OUTRA = "00000000-0000-4000-8000-0000000000a2";
const EMPRESA = "00000000-0000-4000-8000-0000000000b1";
const AGORA = new Date("2026-12-03T15:00:00.000Z");
const C1 = "00000000-0000-4000-8000-0000000000c1";
const C2 = "00000000-0000-4000-8000-0000000000c2";

const EXTRAS = [
  { tipo: "whatsapp", valor: "+5511987654321", origem: "site", encontrado_em: "2026-12-02T10:00:00.000Z" },
  { tipo: "fixo", valor: "+551133334444", origem: "maps", encontrado_em: "2026-12-02T10:00:00.000Z" },
  { tipo: "email", valor: "contato@loja.com.br", origem: "site", encontrado_em: "2026-12-02T10:00:00.000Z" },
];

function empresa(over: Record<string, unknown> = {}) {
  return {
    id: EMPRESA,
    organization_id: ORG,
    legal_name: "Loja Exemplo Ltda",
    trade_name: "Loja Exemplo",
    website: "https://loja.com.br",
    enrichment_status: "completed",
    maps_estado: null,
    site_consultado_em: null,
    brasilapi_raw: {},
    contatos_extras: EXTRAS,
    created_at: "2026-12-01T10:00:00.000Z",
    ...over,
  };
}

function contato(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    organization_id: ORG,
    company_id: EMPRESA,
    person_id: null,
    phone_number: null,
    email: null,
    is_merged_into: null,
    is_anonymized: false,
    created_at: "2026-12-01T10:00:00.000Z",
    ...over,
  };
}

function banco(linhas: Record<string, Record<string, unknown>[]>) {
  return new BancoFalso({
    agora: () => AGORA,
    linhas: { company_people: [], contact_phones: [], ...linhas },
    recusar: recusarNumeroDeOutraFicha,
  });
}

describe("painel do enriquecimento (critério 249)", () => {
  it("sem configuração: desligado, tetos padrão, filas contadas e chave só pelo estado", async () => {
    const db = banco({
      companies: [
        empresa(),
        empresa({ id: crypto.randomUUID(), enrichment_status: "pending", website: null }),
        empresa({ id: crypto.randomUUID(), organization_id: OUTRA, enrichment_status: "pending" }),
      ],
      enriquecimento_config: [],
      enriquecimento_uso: [],
      enriquecimento_instalacao: [{ id: 1, receita_pausada_ate: null }],
      provider_credentials: [],
      map_provider_credentials: [],
    });
    const p = await lerPainelDoEnriquecimento(db.cliente, ORG, AGORA);
    expect(p.ligado).toBe(false);
    expect(p.teto_text_search).toBe(4500);
    expect(p.teto_details).toBe(900);
    expect(p.chave.configurada).toBe(false);
    expect(p.filas).toEqual({ receita: 1, maps: 1, site: 1 });
    expect(p.maps_ultimo_erro).toBeNull();
    expect(JSON.stringify(p)).not.toMatch(/AIza/);
  });

  it("Places API (New) não habilitada vira o passo a passo, e o uso do mês aparece por SKU", async () => {
    const db = banco({
      companies: [],
      enriquecimento_config: [
        {
          organization_id: ORG,
          ligado: true,
          teto_text_search: 100,
          teto_details: 50,
          maps_ultimo_erro: "api_desativada",
          maps_ultimo_erro_detalhe: "PERMISSION_DENIED",
          maps_ultimo_erro_em: "2026-12-03T14:00:00.000Z",
        },
      ],
      enriquecimento_uso: [
        { organization_id: ORG, mes: "2026-12-01", sku: "text_search_pro", quantidade: 7 },
        { organization_id: ORG, mes: "2026-11-01", sku: "text_search_pro", quantidade: 99 },
        { organization_id: ORG, mes: "2026-12-01", sku: "place_details_enterprise", quantidade: 3 },
      ],
      enriquecimento_instalacao: [{ id: 1, receita_pausada_ate: "2026-12-03T16:00:00.000Z" }],
      map_provider_credentials: [],
    });
    const p = await lerPainelDoEnriquecimento(db.cliente, ORG, AGORA);
    expect(p.ligado).toBe(true);
    expect(p.maps_ultimo_erro?.mensagem).toMatch(/Places API \(New\)/);
    expect(p.maps_ultimo_erro?.mensagem).toMatch(/habilite/i);
    expect(p.uso).toEqual({ mes: "2026-12-01", text_search_pro: 7, place_details_enterprise: 3 });
    expect(p.receita_pausada_ate).toBe("2026-12-03T16:00:00.000Z");
  });

  it("gravar o interruptor faz upsert da linha da organização, e o corpo vazio é recusado", async () => {
    const db = banco({ enriquecimento_config: [] });
    await gravarConfigDoEnriquecimento(db.cliente, ORG, C1, { ligado: true }, "req-1");
    await gravarConfigDoEnriquecimento(db.cliente, ORG, C1, { teto_details: 10 }, "req-2");
    const linhas = db.tabela("enriquecimento_config");
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({ organization_id: ORG, ligado: true, teto_details: 10, alterado_por: C1 });
    expect(configDoEnriquecimentoSchema.safeParse({}).success).toBe(false);
    expect(configDoEnriquecimentoSchema.safeParse({ ligado: true, organization_id: OUTRA }).success).toBe(false);
  });
});

describe("copiar para a ficha (critério 249, D11.5)", () => {
  it("WhatsApp vira o telefone principal de uma ficha sem telefone", async () => {
    const db = banco({ companies: [empresa()], contacts: [contato(C1)] });
    const r = await copiarContatoExtraParaFicha(db.cliente, ORG, EMPRESA, {
      contact_id: C1,
      tipo: "whatsapp",
      valor: "+55 (11) 98765-4321",
    });
    expect(r).toEqual({ ok: true, onde: "telefone_principal" });
    expect(db.tabela("contacts")[0]).toMatchObject({ phone_number: "+5511987654321", phone_whatsapp: "sim" });
  });

  it("ficha com telefone: o número entra em contact_phones com o rótulo da origem", async () => {
    const db = banco({ companies: [empresa()], contacts: [contato(C1, { phone_number: "+5511900000000" })] });
    const r = await copiarContatoExtraParaFicha(db.cliente, ORG, EMPRESA, { contact_id: C1, tipo: "fixo", valor: "+551133334444" });
    expect(r).toEqual({ ok: true, onde: "telefone_extra" });
    expect(db.tabela("contact_phones")[0]).toMatchObject({
      contact_id: C1,
      phone_number: "+551133334444",
      rotulo: "Fixo do Maps",
      origem: "enriquecimento",
    });
    expect(db.tabela("contacts")[0]!.phone_number).toBe("+5511900000000");
  });

  it("número que já é de outra ficha: 409, nada gravado", async () => {
    const db = banco({
      companies: [empresa()],
      contacts: [contato(C1), contato(C2, { company_id: null, phone_number: "+5511987654321" })],
    });
    const r = await copiarContatoExtraParaFicha(db.cliente, ORG, EMPRESA, { contact_id: C1, tipo: "whatsapp", valor: "+5511987654321" });
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect(db.tabela("contacts").find((c) => c.id === C1)!.phone_number).toBeNull();
  });

  it("e-mail: entra se a ficha não tem; se tem, 409 e o e-mail fica", async () => {
    const db = banco({ companies: [empresa()], contacts: [contato(C1), contato(C2, { email: "dono@x.com" })] });
    expect(
      await copiarContatoExtraParaFicha(db.cliente, ORG, EMPRESA, { contact_id: C1, tipo: "email", valor: "Contato@Loja.com.br" }),
    ).toEqual({ ok: true, onde: "email" });
    expect(db.tabela("contacts").find((c) => c.id === C1)!.email).toBe("contato@loja.com.br");
    const r = await copiarContatoExtraParaFicha(db.cliente, ORG, EMPRESA, { contact_id: C2, tipo: "email", valor: "contato@loja.com.br" });
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect(db.tabela("contacts").find((c) => c.id === C2)!.email).toBe("dono@x.com");
  });

  it("valor fora da lista da empresa, contato de fora da empresa e empresa de outra organização: recusados", async () => {
    const db = banco({
      companies: [empresa()],
      contacts: [contato(C1), contato(C2, { company_id: null })],
    });
    expect(
      await copiarContatoExtraParaFicha(db.cliente, ORG, EMPRESA, { contact_id: C1, tipo: "celular", valor: "+5511911112222" }),
    ).toMatchObject({ ok: false, status: 404 });
    expect(
      await copiarContatoExtraParaFicha(db.cliente, ORG, EMPRESA, { contact_id: C2, tipo: "whatsapp", valor: "+5511987654321" }),
    ).toMatchObject({ ok: false, status: 422 });
    expect(
      await copiarContatoExtraParaFicha(db.cliente, OUTRA, EMPRESA, { contact_id: C1, tipo: "whatsapp", valor: "+5511987654321" }),
    ).toMatchObject({ ok: false, status: 404 });
    expect(db.tabela("contacts").every((c) => c.phone_number === null)).toBe(true);
  });

  it("contato ligado pela pessoa (company_people) também pode receber", async () => {
    const PESSOA = crypto.randomUUID();
    const db = banco({
      companies: [empresa()],
      contacts: [contato(C1, { company_id: null, person_id: PESSOA })],
      company_people: [{ id: crypto.randomUUID(), organization_id: ORG, company_id: EMPRESA, person_id: PESSOA }],
    });
    expect(
      await copiarContatoExtraParaFicha(db.cliente, ORG, EMPRESA, { contact_id: C1, tipo: "fixo", valor: "+551133334444" }),
    ).toEqual({ ok: true, onde: "telefone_principal" });
  });
});

describe("contatos da empresa por company_id (critério 249, D11.5)", () => {
  it("a ficha da empresa lista o contato ligado por company_id e o da pessoa, sem repetir", async () => {
    const PESSOA = crypto.randomUUID();
    const db = banco({
      companies: [empresa()],
      contacts: [
        contato(C1),
        contato(C2, { company_id: EMPRESA, person_id: PESSOA }),
        contato(crypto.randomUUID(), { company_id: null }),
        contato(crypto.randomUUID(), { organization_id: OUTRA }),
      ],
      company_people: [
        {
          id: crypto.randomUUID(),
          organization_id: ORG,
          company_id: EMPRESA,
          person_id: PESSOA,
          is_primary: true,
          created_at: "2026-12-01T10:00:00.000Z",
        },
      ],
      people: [{ id: PESSOA, organization_id: ORG, full_name: "Ana", email: null, normalized_name: "ana" }],
    });
    const r = await getCompanyHandler(db.cliente as never, { organization_id: ORG, requestId: "r", actor: { type: "user", id: C1, role: "agent" } } as never, EMPRESA);
    const ids = (r.contacts as { id: string }[]).map((c) => c.id).sort();
    expect(ids).toEqual([C1, C2].sort());
  });
});
