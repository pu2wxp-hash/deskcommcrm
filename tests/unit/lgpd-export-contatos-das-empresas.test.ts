import { describe, expect, it, vi } from "vitest";

/**
 * O EXPORT DO TITULAR TRAZ O QUE O ENRIQUECIMENTO ACHOU DELE NAS EMPRESAS (MP1, D11.6).
 *
 * `companies.contatos_extras` guarda todo telefone e e-mail achado na Receita, no
 * Maps e no site. Quando um deles é o telefone (da ficha ou extra) ou o e-mail do
 * titular, a anonimização o tira da lista (`fn_enriquecimento_ao_anonimizar`) — e
 * o pedido de acesso tem de entregá-lo. O que é de outra pessoa não vai.
 *
 * O banco falso só devolve a empresa cujo `contatos_extras` CONTÉM o valor pedido
 * (como o `@>` do Postgres) — senão o teste passaria verde por acaso.
 *
 * ─── SABOTAGEM ───────────────────────────────────────────────────────────────
 * - Tirar o bloco de `contatos_nas_empresas` do coletor: os três casos caem.
 * - Casar só o telefone da ficha (sem os extras): o item do número extra some.
 */

const ORG = "org-1";
const CONTATO = "c1";

const CONTATO_DO_BANCO = {
  id: CONTATO, name: "Titular", display_name: "Titular", address_book_name: null,
  email: "Titular@Exemplo.com.br", phone_number: "+5511999998888", wa_lid: null,
  cpf_encrypted: null, birthdate: null, is_blocked: false, is_anonymized: false,
  consent: {}, tags: [], source: "manual", source_metadata: {}, custom_fields: {},
  created_at: "2026-01-02T03:04:05.000Z", last_activity_at: null, first_service_at: null,
};

const TODAS_AS_EMPRESAS = [
  {
    id: "emp-1", legal_name: "PADARIA EXEMPLO LTDA", trade_name: "Padaria Exemplo",
    contatos_extras: [
      { tipo: "celular", valor: "+5511999998888", origem: "site", encontrado_em: "2026-12-01T00:00:00.000Z" },
      { tipo: "email", valor: "titular@exemplo.com.br", origem: "receita", encontrado_em: "2026-12-01T00:00:00.000Z" },
      { tipo: "fixo", valor: "+551133334444", origem: "maps", encontrado_em: "2026-12-01T00:00:00.000Z" },
    ],
  },
  {
    id: "emp-2", legal_name: "OUTRA LTDA", trade_name: null,
    contatos_extras: [{ tipo: "whatsapp", valor: "+5521977776666", origem: "site", encontrado_em: "2026-12-02T00:00:00.000Z" }],
  },
  {
    id: "emp-3", legal_name: "SEM NADA DELE", trade_name: null,
    contatos_extras: [{ tipo: "celular", valor: "+5511911112222", origem: "site", encontrado_em: "2026-12-02T00:00:00.000Z" }],
  },
];

let EMPRESAS = TODAS_AS_EMPRESAS;
const extras: Record<string, unknown>[] = [{ phone_number: "+5521977776666", tipo: "celular", whatsapp: "sim", rotulo: null, origem: "manual", wa_lid: null, created_at: "2026-10-02T10:00:00.000Z" }];

vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.test" } }));
vi.mock("@/lib/instalacao/config", () => ({ valorDaInstalacao: async () => ({ valor: "" }) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => {
    const org = { legal_name: "Org LTDA", display_name: "Org", country: null, timezone: "America/Sao_Paulo" };
    const consulta = (tabela: string): unknown => {
      let colunas: string[] | null = null;
      let contem: Array<Record<string, unknown>> | null = null;
      const linhas = (): Record<string, unknown>[] => {
        if (tabela === "contact_phones") return extras;
        if (tabela === "companies") {
          if (!contem) return [];
          const alvo = contem;
          return EMPRESAS.filter((e) =>
            alvo.every((a) => e.contatos_extras.some((i) => Object.entries(a).every(([k, v]) => (i as Record<string, unknown>)[k] === v))),
          );
        }
        return [];
      };
      const linhaUnica = (): Record<string, unknown> | null => {
        if (tabela === "organizations") return org;
        if (tabela !== "contacts" || colunas === null) return null;
        const pedidas = colunas;
        return Object.fromEntries(Object.entries(CONTATO_DO_BANCO).filter(([k]) => pedidas.includes(k)));
      };
      const projetar = (rows: Record<string, unknown>[]) =>
        colunas === null ? rows : rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => colunas!.includes(k))));
      const q: unknown = new Proxy({}, {
        get(_, prop) {
          if (prop === "then")
            return (ok: (v: unknown) => unknown, erro: (e: unknown) => unknown) => {
              const data = tabela === "organizations" ? [org] : projetar(linhas());
              return Promise.resolve({ data, error: null, count: 0 }).then(ok, erro);
            };
          if (prop === "maybeSingle" || prop === "single") return async () => ({ data: linhaUnica(), error: null });
          if (prop === "select")
            return (sel?: string) => {
              if (typeof sel === "string") colunas = sel.split(",").map((c) => c.trim());
              return q;
            };
          if (prop === "contains")
            return (campo: string, valor: string) => {
              if (campo === "contatos_extras") contem = JSON.parse(valor) as Array<Record<string, unknown>>;
              return q;
            };
          return () => q;
        },
      });
      return q;
    };
    return { from: consulta, rpc: async () => ({ data: null, error: null }) };
  },
}));

import { collectExportData } from "@/lib/lgpd/export-collector";

async function coletar() {
  return collectExportData({ organizationId: ORG, requestId: "r1", contactId: CONTATO, externalCustomerId: null });
}

describe("export LGPD: contatos do titular achados pelo enriquecimento das empresas", () => {
  it("entrega o telefone da ficha e o e-mail (em minúsculas), com empresa, origem e data", async () => {
    const p = await coletar();
    const itens = p.b2b?.contatos_nas_empresas ?? [];
    expect(itens).toEqual(
      expect.arrayContaining([
        { company_id: "emp-1", empresa: "Padaria Exemplo", tipo: "celular", valor: "+5511999998888", origem: "site", encontrado_em: "2026-12-01T00:00:00.000Z" },
        { company_id: "emp-1", empresa: "Padaria Exemplo", tipo: "email", valor: "titular@exemplo.com.br", origem: "receita", encontrado_em: "2026-12-01T00:00:00.000Z" },
      ]),
    );
  });

  it("entrega o item do telefone EXTRA da ficha", async () => {
    const p = await coletar();
    expect(p.b2b?.contatos_nas_empresas).toEqual(
      expect.arrayContaining([expect.objectContaining({ company_id: "emp-2", empresa: "OUTRA LTDA", valor: "+5521977776666" })]),
    );
  });

  it("não entrega o que é de outra pessoa (o fixo do Maps, o celular de outra empresa)", async () => {
    const p = await coletar();
    const valores = (p.b2b?.contatos_nas_empresas ?? []).map((i) => i.valor);
    expect(valores).not.toContain("+551133334444");
    expect(valores).not.toContain("+5511911112222");
    expect(valores).toHaveLength(3);
  });

  it("sem nada dele nas empresas, o bloco não aparece", async () => {
    EMPRESAS = [TODAS_AS_EMPRESAS[2]!];
    const p = await coletar();
    EMPRESAS = TODAS_AS_EMPRESAS;
    expect(p.b2b?.contatos_nas_empresas).toBeUndefined();
  });
});
