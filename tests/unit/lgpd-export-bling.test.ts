/**
 * MP1 · 242 — a exportação LGPD inclui o comprador do Bling e os pedidos dele,
 * sem as chaves internas (hash do documento, CPF cifrado). Sem comprador, as
 * seções não aparecem (o arquivo dos demais titulares não muda).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ admin: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: mock.admin }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }));
import { collectExportData } from "@/lib/lgpd/export-collector";

type Row = Record<string, unknown>;
const ORG = "tenant-a";
const CONTACT = "contact-a";
const request = {
  organizationId: ORG,
  requestId: "export-1",
  contactId: CONTACT,
  externalCustomerId: null,
};
let rows: Record<string, Row[]>;

class ReadQuery {
  columns = "";
  filters: [string, unknown][] = [];
  ins: [string, unknown[]][] = [];
  page: [number, number] = [0, 100000];
  constructor(readonly table: string) {}
  select(columns: string) {
    this.columns = columns;
    return this;
  }
  eq(key: string, value: unknown) {
    this.filters.push([key, value]);
    return this;
  }
  in(key: string, values: unknown[]) {
    this.ins.push([key, values]);
    return this;
  }
  order() {
    return this;
  }
  limit(limit: number) {
    this.page = [0, limit - 1];
    return this;
  }
  range(from: number, to: number) {
    this.page = [from, to];
    return this;
  }
  or() {
    return this;
  }
  async maybeSingle() {
    const result = await this.execute();
    return { ...result, data: result.data?.[0] ?? null };
  }
  then(resolve: (result: unknown) => unknown, reject?: (error: unknown) => unknown) {
    return this.execute().then(resolve, reject);
  }
  async execute() {
    const data = (rows[this.table] ?? [])
      .filter((row) => this.filters.every(([key, value]) => row[key] === value))
      .filter((row) => this.ins.every(([key, values]) => values.includes(row[key])))
      .slice(this.page[0], this.page[1] + 1)
      .map((row) =>
        Object.fromEntries(
          this.columns
            .split(",")
            .map((column) => column.trim())
            .map((column) => [column, row[column]]),
        ),
      );
    return { data, error: null };
  }
}

beforeEach(() => {
  rows = {
    organizations: [{ id: ORG, legal_name: "Loja Teste", display_name: "Teste", dpo_email: null }],
    contacts: [{ id: CONTACT, organization_id: ORG, name: "Ana Compradora", created_at: "2026-09-15T00:00:00Z" }],
    bling_compradores: [
      {
        id: "comprador-a",
        organization_id: ORG,
        contact_id: CONTACT,
        doc_tipo: "cpf",
        tipo_pessoa: "F",
        nome: "Ana Compradora",
        cnpj: null,
        doc_hash: "hash-interno",
        cpf_cifrado: "\\xcifrado",
        dados: { por_contato: {} },
        agregados: {},
        ignorado: false,
        ignorado_motivo: null,
        created_at: "2026-11-01T00:00:00Z",
        updated_at: "2026-11-01T00:00:00Z",
      },
    ],
    bling_pedidos: [
      {
        id: 10,
        organization_id: ORG,
        comprador_id: "comprador-a",
        doc_hash: "hash-interno",
        numero: "10",
        numero_loja: "ML-10",
        data: "2026-11-20",
        total: 160.65,
        loja_id: 201,
        contato_nome: "Ana Compradora",
        detalhe: null,
        excluido: false,
        contou_em: "2026-11-21T00:00:00Z",
      },
    ],
  };
  mock.admin.mockReturnValue({ from: (table: string) => new ReadQuery(table) });
});

describe("MP1 · 242 — exportação LGPD com o Bling", () => {
  it("entrega o comprador e os pedidos dele, sem hash nem documento cifrado", async () => {
    const payload = await collectExportData(request);
    expect(payload.bling_compradores).toEqual([expect.objectContaining({ id: "comprador-a", nome: "Ana Compradora", doc_tipo: "cpf" })]);
    expect(payload.bling_pedidos).toEqual([expect.objectContaining({ id: 10, numero_loja: "ML-10", total: 160.65 })]);
    const texto = JSON.stringify({ c: payload.bling_compradores, p: payload.bling_pedidos });
    expect(texto).not.toContain("hash-interno");
    expect(texto).not.toContain("cifrado");
  });

  it("titular sem comprador do Bling: as seções não aparecem", async () => {
    rows.bling_compradores = [];
    rows.bling_pedidos = [];
    const payload = await collectExportData(request);
    expect(payload.bling_compradores).toBeUndefined();
    expect(payload.bling_pedidos).toBeUndefined();
  });
});
