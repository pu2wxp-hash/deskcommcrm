/**
 * Banco em memória para os testes do enriquecimento das empresas (MP1, parte B).
 *
 * Imita o pedaço do PostgREST que `enrich*.ts` usa — `eq`, `neq`, `is`, `in`,
 * `not(… is null)`, `not(… in (…))`, `or(a.is.null,a.lte.X)`, `lt`/`lte`/`gt`,
 * `order` (várias colunas), `limit`, `select`/`insert`/`update`/`upsert`,
 * `single`/`maybeSingle` — e as duas funções do banco do enriquecimento, com a
 * mesma regra do SQL (que `tests/invariants/enriquecimento-das-empresas.test.ts`
 * prova no Postgres de verdade). Método desconhecido lança com o nome.
 *
 * `recusar` simula as travas do banco: devolve o erro (ex.: 23505 de "um número,
 * uma ficha") para a linha que o banco recusaria.
 */
import { randomUUID } from "node:crypto";

type Linha = Record<string, unknown>;
type Cond = (l: Linha) => boolean;
export type ErroFalso = { code: string; message: string };

export interface OpcoesDoBanco {
  linhas?: Record<string, Linha[]>;
  recusar?: (tabela: string, linha: Linha, banco: Record<string, Linha[]>) => ErroFalso | null;
  agora?: () => Date;
}

function valor(v: unknown): string | null {
  return v === null || v === undefined ? null : String(v);
}

function cmp(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** `coluna` ou `coluna->>chave` (o caminho JSON do PostgREST, só um nível). */
function ler(l: Linha, coluna: string): unknown {
  const [col, chave] = coluna.split("->>");
  if (chave === undefined) return l[col as string];
  const obj = l[col as string];
  if (!obj || typeof obj !== "object") return null;
  const v = (obj as Record<string, unknown>)[chave];
  return v === null || v === undefined ? null : typeof v === "object" ? JSON.stringify(v) : String(v);
}

function condicaoSimples(colunaBruta: string, op: string, alvo: string): Cond {
  const coluna = "__v";
  const comValor = (c: Cond): Cond => (l) => c({ __v: ler(l, colunaBruta) });
  return comValor(condicaoDireta(coluna, op, alvo));
}

function condicaoDireta(coluna: string, op: string, alvo: string): Cond {
  switch (op) {
    case "neq":
      return (l) => l[coluna] != null && valor(l[coluna]) !== alvo;
    case "is":
      return (l) => (alvo === "null" ? l[coluna] == null : String(l[coluna]) === alvo);
    case "eq":
      return (l) => valor(l[coluna]) === alvo;
    case "lte":
      return (l) => l[coluna] != null && cmp(l[coluna], alvo) <= 0;
    case "lt":
      return (l) => l[coluna] != null && cmp(l[coluna], alvo) < 0;
    case "gte":
      return (l) => l[coluna] != null && cmp(l[coluna], alvo) >= 0;
    case "gt":
      return (l) => l[coluna] != null && cmp(l[coluna], alvo) > 0;
    default:
      throw new Error(`operador ${op} não suportado pelo banco falso`);
  }
}

class Consulta {
  private conds: Cond[] = [];
  private op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  private payload: unknown;
  private devolve = false;
  private ordem: Array<[string, boolean]> = [];
  private lim: number | null = null;
  private modo: "lista" | "single" | "maybe" = "lista";
  private conflito: string[] = ["id"];
  /** `select(…, { count: "exact", head: true })`: devolve só `count`. */
  private soContagem = false;

  constructor(
    private readonly banco: BancoFalso,
    private readonly tabela: string,
  ) {}

  select(_c?: string, o?: { count?: "exact"; head?: boolean }): this {
    if (this.op !== "select") this.devolve = true;
    if (o?.head) this.soContagem = true;
    return this;
  }
  insert(p: unknown): this {
    this.op = "insert";
    this.payload = p;
    return this;
  }
  update(p: unknown): this {
    this.op = "update";
    this.payload = p;
    return this;
  }
  upsert(p: unknown, o?: { onConflict?: string }): this {
    this.op = "upsert";
    this.payload = p;
    if (o?.onConflict) this.conflito = o.onConflict.split(",").map((s) => s.trim());
    return this;
  }
  delete(): this {
    this.op = "delete";
    return this;
  }
  eq(c: string, v: unknown): this {
    this.conds.push((l) => valor(l[c]) === valor(v));
    return this;
  }
  neq(c: string, v: unknown): this {
    this.conds.push((l) => valor(l[c]) !== valor(v));
    return this;
  }
  is(c: string, v: unknown): this {
    this.conds.push((l) => (v === null ? l[c] == null : l[c] === v));
    return this;
  }
  in(c: string, vs: readonly unknown[]): this {
    const s = new Set(vs.map(valor));
    this.conds.push((l) => s.has(valor(l[c])));
    return this;
  }
  lt(c: string, v: unknown): this {
    this.conds.push(condicaoSimples(c, "lt", String(v)));
    return this;
  }
  lte(c: string, v: unknown): this {
    this.conds.push(condicaoSimples(c, "lte", String(v)));
    return this;
  }
  gt(c: string, v: unknown): this {
    this.conds.push(condicaoSimples(c, "gt", String(v)));
    return this;
  }
  gte(c: string, v: unknown): this {
    this.conds.push(condicaoSimples(c, "gte", String(v)));
    return this;
  }
  not(c: string, op: string, v: unknown): this {
    if (op === "is" && v === null) this.conds.push((l) => l[c] != null);
    else if (op === "in") {
      const s = new Set(String(v).replace(/^\(|\)$/g, "").split(",").filter(Boolean));
      this.conds.push((l) => !s.has(String(l[c])));
    } else throw new Error(`not(${op}) não suportado pelo banco falso`);
    return this;
  }
  or(expr: string): this {
    const partes = expr.split(",").map((p) => {
      const [col, op, ...resto] = p.split(".");
      return condicaoSimples(col as string, op as string, resto.join("."));
    });
    this.conds.push((l) => partes.some((c) => c(l)));
    return this;
  }
  order(c: string, o?: { ascending?: boolean }): this {
    this.ordem.push([c, o?.ascending !== false]);
    return this;
  }
  limit(n: number): this {
    this.lim = n;
    return this;
  }
  single(): this {
    this.modo = "single";
    return this;
  }
  maybeSingle(): this {
    this.modo = "maybe";
    return this;
  }

  then<A, B = never>(ok?: ((v: { data: unknown; error: ErroFalso | null }) => A) | null, falha?: ((e: unknown) => B) | null) {
    return Promise.resolve()
      .then(() => this.executar())
      .then(ok, falha);
  }

  private executar(): { data: unknown; error: ErroFalso | null } {
    const viva = (this.banco.linhas[this.tabela] ??= []);
    const alcancadas = () => viva.filter((l) => this.conds.every((c) => c(l)));
    let saida: Linha[] = [];
    if (this.op === "select") {
      saida = alcancadas();
      if (this.ordem.length > 0) {
        saida = [...saida].sort((a, b) => {
          for (const [c, asc] of this.ordem) {
            const r = cmp(a[c] ?? "", b[c] ?? "");
            if (r !== 0) return asc ? r : -r;
          }
          return 0;
        });
      }
      if (this.lim !== null) saida = saida.slice(0, this.lim);
      if (this.soContagem) return { data: null, error: null, count: saida.length } as { data: unknown; error: null };
      this.devolve = true;
    } else if (this.op === "update") {
      for (const l of alcancadas()) {
        const nova = { ...l, ...(this.payload as Linha) };
        const erro = this.banco.recusar?.(this.tabela, nova, this.banco.linhas) ?? null;
        if (erro) return { data: null, error: erro };
        Object.assign(l, this.payload as Linha, { updated_at: this.banco.agora().toISOString() });
        saida.push(l);
      }
    } else if (this.op === "insert" || this.op === "upsert") {
      for (const p of (Array.isArray(this.payload) ? this.payload : [this.payload]) as Linha[]) {
        const existente =
          this.op === "upsert" ? viva.find((l) => this.conflito.every((c) => valor(l[c]) === valor(p[c]))) : undefined;
        if (existente) {
          Object.assign(existente, p);
          saida.push(existente);
          continue;
        }
        const linha: Linha = {
          id: randomUUID(),
          created_at: this.banco.agora().toISOString(),
          updated_at: this.banco.agora().toISOString(),
          ...p,
        };
        const erro = this.banco.recusar?.(this.tabela, linha, this.banco.linhas) ?? null;
        if (erro) return { data: null, error: erro };
        viva.push(linha);
        saida.push(linha);
      }
    } else {
      saida = alcancadas();
      for (const l of saida) viva.splice(viva.indexOf(l), 1);
    }
    const copias = saida.map((l) => structuredClone(l));
    if (this.modo === "lista") return { data: this.devolve ? copias : null, error: null };
    if (copias.length === 1) return { data: copias[0], error: null };
    if (copias.length === 0 && this.modo === "maybe") return { data: null, error: null };
    return { data: null, error: { code: "PGRST116", message: "não é uma linha só" } };
  }
}

export class BancoFalso {
  readonly linhas: Record<string, Linha[]>;
  readonly recusar: OpcoesDoBanco["recusar"];
  readonly agora: () => Date;
  readonly rpcs: Array<{ nome: string; args: Record<string, unknown> }> = [];

  constructor(opts: OpcoesDoBanco = {}) {
    this.linhas = structuredClone(opts.linhas ?? {});
    this.recusar = opts.recusar;
    this.agora = opts.agora ?? (() => new Date());
  }

  tabela(nome: string): Linha[] {
    return (this.linhas[nome] ??= []);
  }

  from(tabela: string): Consulta {
    return new Consulta(this, tabela);
  }

  async rpc(nome: string, args: Record<string, unknown>): Promise<{ data: unknown; error: ErroFalso | null }> {
    this.rpcs.push({ nome, args });
    if (nome === "fn_enriquecimento_marcar") return { data: this.marcar(args), error: null };
    if (nome === "fn_enriquecimento_reservar_uso") return { data: this.reservar(args), error: null };
    throw new Error(`rpc ${nome} não suportada pelo banco falso`);
  }

  /** Mesma regra de `fn_enriquecimento_marcar` (migration 9624). */
  private marcar(a: Record<string, unknown>): boolean {
    const c = this.tabela("contacts").find(
      (l) => l.id === a.p_contato && l.organization_id === a.p_org && l.is_anonymized !== true && l.is_merged_into == null,
    );
    if (!c) return false;
    const atual = (c.tags as string[] | null) ?? [];
    const remover = new Set(((a.p_remover as string[] | null) ?? []).filter((t) => t.startsWith("enr:")));
    const novas = atual.filter((t) => !remover.has(t));
    const adicionar = [...new Set(((a.p_adicionar as string[] | null) ?? []).filter((t) => t.startsWith("enr:") && !novas.includes(t)))].sort();
    const final = [...novas, ...adicionar];
    if (JSON.stringify(final) === JSON.stringify(atual)) return false;
    c.tags = final;
    return true;
  }

  /** Mesma regra de `fn_enriquecimento_reservar_uso` (migration 9624). */
  private reservar(a: Record<string, unknown>): boolean {
    const teto = Number(a.p_teto);
    if (!Number.isFinite(teto) || teto < 1) return false;
    const d = this.agora();
    const mes = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-01`;
    const uso = this.tabela("enriquecimento_uso");
    let l = uso.find((x) => x.organization_id === a.p_org && x.sku === a.p_sku && x.mes === mes);
    if (!l) {
      l = { organization_id: a.p_org, sku: a.p_sku, mes, quantidade: 0 };
      uso.push(l);
    }
    if ((l.quantidade as number) >= teto) return false;
    l.quantidade = (l.quantidade as number) + 1;
    return true;
  }

  get cliente(): never {
    return this as unknown as never;
  }
}

/** A trava "um número, uma ficha" (9043), no que os testes precisam: o mesmo número em duas fichas vivas da organização. */
export function recusarNumeroDeOutraFicha(tabela: string, linha: Linha, banco: Record<string, Linha[]>): ErroFalso | null {
  const numero = tabela === "contacts" ? linha.phone_number : tabela === "contact_phones" ? linha.phone_number : null;
  if (!numero) return null;
  const dono = tabela === "contacts" ? linha.id : linha.contact_id;
  const org = linha.organization_id;
  const principal = (banco.contacts ?? []).find(
    (c) => c.organization_id === org && c.phone_number === numero && c.id !== dono && c.is_merged_into == null,
  );
  const extra = (banco.contact_phones ?? []).find(
    (p) => p.organization_id === org && p.phone_number === numero && (tabela === "contact_phones" || p.contact_id !== dono) && p !== linha,
  );
  return principal || extra ? { code: "23505", message: "telefone_de_outra_ficha" } : null;
}
