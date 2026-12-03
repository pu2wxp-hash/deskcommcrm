/**
 * BANCO FALSO DA INTEGRAÇÃO COM O BLING (MP1) — um dublê do supabase-js que
 * APLICA os filtros, as unicidades e as atualizações, para as fases de
 * `lib/bling` rodarem de ponta a ponta contra o Bling simulado.
 *
 * O que ele prova: a lógica das fases (o que é lido, gravado, pulado e
 * recalculado). O que ele NÃO prova: o SQL. As funções do banco que as fases
 * chamam (`fn_bling_regravar_marcacoes`, `fn_bling_reservar_token`, o gatilho
 * de anonimização…) estão imitadas aqui com a MESMA regra, e o SQL de verdade
 * é provado em `tests/invariants/bling-compradores.test.ts` (`pnpm test:db`).
 *
 * Método que o dublê não conhece LANÇA, com o nome dele.
 */
import { createHash, createHmac, randomUUID } from "node:crypto";

type Linha = Record<string, unknown>;
type Cond = (l: Linha) => boolean;
type Resultado = { data: unknown; error: { code?: string; message: string } | null; count: number | null };

/** Unicidades conferidas no insert/upsert (as do baseline que as fases tocam). */
const UNICOS: Record<string, string[][]> = {
  bling_conexoes: [["organization_id"]],
  bling_estado: [["organization_id"]],
  bling_compradores: [["organization_id", "bling_empresa_id", "doc_hash"]],
  bling_comprador_contatos: [["organization_id", "bling_empresa_id", "bling_contato_id"]],
  bling_pedidos: [["organization_id", "bling_empresa_id", "id"]],
  orders: [["organization_id", "external_provider", "external_id"]],
  crm_leads: [["organization_id", "source", "external_id"]],
  crm_pipelines: [["organization_id", "slug"]],
  contacts: [["organization_id", "phone_number"], ["organization_id", "cpf_hash"], ["organization_id", "email"]],
  contact_phones: [["organization_id", "phone_number"]],
  companies: [["organization_id", "normalized_cnpj"]],
};

/** Os `default` das colunas (os do baseline) que as fases leem sem gravar. */
const PADROES: Record<string, () => Linha> = {
  bling_conexoes: () => ({ estado: "sem_credenciais" }),
  bling_estado: () => ({
    geracao: 0,
    mapa_lojas: {},
    situacoes_marcadas: {},
    familias: {},
    faixas: { ticket_baixo: 150, ticket_alto: 400 },
    teto_diario: 50000,
    cursores: {},
    cache: {},
    uso_chamadas: 0,
    dias_no_teto: 0,
    falhas_seguidas: 0,
    recalcular_tudo: false,
  }),
  bling_compradores: () => ({ dados: {}, ignorado: false, ignorado_para_sempre: false, congelado: false, agregados: {} }),
  bling_pedidos: () => ({ total: 0, loja_id: 0, excluido: false, visto_em: new Date().toISOString() }),
  bling_envios_ao_funil: () => ({ filtro: {}, selecionados: [], cursor: 0, criados: 0, pulados: {}, estado: "na_fila" }),
  bling_execucoes: () => ({ chamadas: 0, contagens: {}, efeito: false }),
  crm_pipelines: () => ({ is_archived: false, is_default: false, settings: {} }),
  crm_stages: () => ({ is_archived: false, is_won: false, is_lost: false }),
  contacts: () => ({ is_anonymized: false, is_merged_into: null, tags: [], custom_fields: {}, last_activity_at: null }),
  crm_leads: () => ({ is_archived: false, custom_fields: {}, tags: [] }),
  orders: () => ({ is_anonymized: false }),
};

/** Tabelas sem `id` uuid gerado. */
const SEM_ID = new Set(["bling_estado", "bling_comprador_contatos", "bling_pedidos", "bling_instalacao"]);

function valorDe(l: Linha, col: string): unknown {
  return l[col];
}

function comparar(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a) < String(b) ? -1 : 1;
}

function parseLiteral(v: string): unknown {
  if (v === "null") return null;
  if (v === "true") return true;
  if (v === "false") return false;
  return v;
}

/** `a.is.null,a.lt.X` → condição. Só o que as fases usam. */
function parseOr(expr: string): Cond {
  const partes = expr.split(",").map((p) => {
    const [col, op, ...resto] = p.split(".");
    const v = resto.join(".");
    return { col: col as string, op: op as string, v };
  });
  return (l) =>
    partes.some(({ col, op, v }) => {
      const x = valorDe(l, col);
      if (op === "is") return v === "null" ? x === null || x === undefined : x === parseLiteral(v);
      if (op === "eq") return String(x) === v;
      if (op === "lt") return x !== null && x !== undefined && comparar(x, v) < 0;
      if (op === "gt") return x !== null && x !== undefined && comparar(x, v) > 0;
      if (op === "lte") return x !== null && x !== undefined && comparar(x, v) <= 0;
      throw new Error(`banco falso: .or com operador ${op} não implementado`);
    });
}

export type FuncaoRpc = (args: Record<string, unknown>, banco: BancoFalsoDoBling) => unknown;

export class BancoFalsoDoBling {
  readonly tabelas = new Map<string, Linha[]>();
  readonly rpcs: { nome: string; args: Record<string, unknown> }[] = [];
  readonly escritas: { tabela: string; operacao: string }[] = [];
  readonly funcoes: Record<string, FuncaoRpc>;

  constructor(extras: Record<string, FuncaoRpc> = {}) {
    this.funcoes = { ...FUNCOES_PADRAO, ...extras };
    this.tabela("bling_instalacao").push({ id: 1, janela_inicio: new Date(0).toISOString(), chamadas_token: 0 });
  }

  tabela(nome: string): Linha[] {
    let t = this.tabelas.get(nome);
    if (!t) {
      t = [];
      this.tabelas.set(nome, t);
    }
    return t;
  }

  linhas(nome: string, filtro: Cond = () => true): Linha[] {
    return this.tabela(nome).filter(filtro);
  }

  inserir(nome: string, linha: Linha): Linha {
    const nova = { ...(PADROES[nome]?.() ?? {}), ...linha };
    if (!SEM_ID.has(nome) && nova.id === undefined) nova.id = randomUUID();
    if (nova.created_at === undefined) nova.created_at = new Date().toISOString();
    this.tabela(nome).push(nova);
    return nova;
  }

  from(nome: string) {
    return new Consulta(this, nome);
  }

  async rpc(nome: string, args: Record<string, unknown> = {}): Promise<Resultado> {
    this.rpcs.push({ nome, args });
    const f = this.funcoes[nome];
    if (!f) throw new Error(`banco falso: rpc ${nome} não implementada`);
    try {
      return { data: f(args, this), error: null, count: null };
    } catch (e) {
      return { data: null, error: { message: (e as Error).message }, count: null };
    }
  }

  conflito(nome: string, linha: Linha, ignorar?: Linha): Linha | undefined {
    for (const chave of UNICOS[nome] ?? []) {
      if (chave.some((c) => linha[c] === null || linha[c] === undefined)) continue;
      const achada = this.tabela(nome).find(
        (l) => l !== ignorar && chave.every((c) => l[c] === linha[c]) && !(nome === "contacts" && l.is_merged_into),
      );
      if (achada) return achada;
    }
    return undefined;
  }
}

class Consulta implements PromiseLike<Resultado> {
  private conds: Cond[] = [];
  private op: "select" | "insert" | "upsert" | "update" | "delete" = "select";
  private payload: Linha[] = [];
  private patch: Linha = {};
  private ordem: { col: string; asc: boolean }[] = [];
  private faixa: [number, number] | null = null;
  private teto: number | null = null;
  private umSo: "single" | "maybe" | null = null;
  private devolver = false;
  private comContagem = false;
  private soCabeca = false;
  private onConflict: string[] | null = null;
  private ignorarDuplicados = false;

  constructor(
    private readonly banco: BancoFalsoDoBling,
    private readonly nome: string,
  ) {}

  select(_cols?: string, opcoes?: { count?: string; head?: boolean }) {
    if (this.op === "select") {
      this.comContagem = Boolean(opcoes?.count);
      this.soCabeca = Boolean(opcoes?.head);
    } else this.devolver = true;
    return this;
  }
  insert(l: Linha | Linha[]) {
    this.op = "insert";
    this.payload = Array.isArray(l) ? l : [l];
    return this;
  }
  upsert(l: Linha | Linha[], o?: { onConflict?: string; ignoreDuplicates?: boolean }) {
    this.op = "upsert";
    this.payload = Array.isArray(l) ? l : [l];
    this.onConflict = o?.onConflict ? o.onConflict.split(",").map((s) => s.trim()) : null;
    this.ignorarDuplicados = Boolean(o?.ignoreDuplicates);
    return this;
  }
  update(p: Linha) {
    this.op = "update";
    this.patch = p;
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }
  eq(c: string, v: unknown) {
    this.conds.push((l) => l[c] === v || (l[c] !== undefined && l[c] !== null && v !== null && String(l[c]) === String(v)));
    return this;
  }
  neq(c: string, v: unknown) {
    this.conds.push((l) => l[c] !== v);
    return this;
  }
  in(c: string, vs: readonly unknown[]) {
    const s = new Set(vs.map(String));
    this.conds.push((l) => l[c] !== null && l[c] !== undefined && s.has(String(l[c])));
    return this;
  }
  is(c: string, v: unknown) {
    this.conds.push((l) => (v === null ? l[c] === null || l[c] === undefined : l[c] === v));
    return this;
  }
  not(c: string, op: string, v: unknown) {
    if (op === "is" && v === null) this.conds.push((l) => l[c] !== null && l[c] !== undefined);
    else if (op === "in") {
      const lista = String(v).replace(/^\(|\)$/g, "").split(",").map((x) => x.replace(/"/g, ""));
      this.conds.push((l) => !lista.includes(String(l[c])));
    } else throw new Error(`banco falso: not ${op} não implementado`);
    return this;
  }
  gt(c: string, v: unknown) {
    this.conds.push((l) => l[c] !== null && l[c] !== undefined && comparar(l[c], v) > 0);
    return this;
  }
  gte(c: string, v: unknown) {
    this.conds.push((l) => l[c] !== null && l[c] !== undefined && comparar(l[c], v) >= 0);
    return this;
  }
  lt(c: string, v: unknown) {
    this.conds.push((l) => l[c] !== null && l[c] !== undefined && comparar(l[c], v) < 0);
    return this;
  }
  lte(c: string, v: unknown) {
    this.conds.push((l) => l[c] !== null && l[c] !== undefined && comparar(l[c], v) <= 0);
    return this;
  }
  or(expr: string) {
    this.conds.push(parseOr(expr));
    return this;
  }
  contains(c: string, vs: readonly unknown[]) {
    this.conds.push((l) => Array.isArray(l[c]) && vs.every((v) => (l[c] as unknown[]).includes(v)));
    return this;
  }
  overlaps(c: string, vs: readonly unknown[]) {
    this.conds.push((l) => Array.isArray(l[c]) && vs.some((v) => (l[c] as unknown[]).includes(v)));
    return this;
  }
  order(c: string, o?: { ascending?: boolean }) {
    this.ordem.push({ col: c, asc: o?.ascending !== false });
    return this;
  }
  range(de: number, ate: number) {
    this.faixa = [de, ate];
    return this;
  }
  limit(n: number) {
    this.teto = n;
    return this;
  }
  single() {
    this.umSo = "single";
    return this;
  }
  maybeSingle() {
    this.umSo = "maybe";
    return this;
  }

  then<A = Resultado, B = never>(ok?: ((v: Resultado) => A | PromiseLike<A>) | null, erro?: ((e: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
    return Promise.resolve()
      .then(() => this.executar())
      .then(ok, erro);
  }

  private casa(l: Linha): boolean {
    return this.conds.every((c) => c(l));
  }

  private executar(): Resultado {
    const t = this.banco.tabela(this.nome);
    if (this.op !== "select") this.banco.escritas.push({ tabela: this.nome, operacao: this.op });
    if (this.op === "insert" || this.op === "upsert") {
      const saida: Linha[] = [];
      for (const p of this.payload) {
        if (this.op === "upsert" && this.onConflict) {
          const chave = this.onConflict;
          const existente = t.find((l) => chave.every((c) => String(l[c]) === String(p[c])));
          if (existente) {
            if (!this.ignorarDuplicados) Object.assign(existente, p);
            if (!this.ignorarDuplicados) saida.push(existente);
            continue;
          }
        }
        const c = this.banco.conflito(this.nome, p);
        if (c) return { data: null, error: { code: "23505", message: `duplicate key em ${this.nome}` }, count: null };
        saida.push(this.banco.inserir(this.nome, p));
      }
      return this.fim(saida);
    }
    if (this.op === "update") {
      const alvo = t.filter((l) => this.casa(l));
      for (const l of alvo) {
        const novo = { ...l, ...this.patch };
        const c = this.banco.conflito(this.nome, novo, l);
        if (c) return { data: null, error: { code: "23505", message: `duplicate key em ${this.nome}` }, count: null };
      }
      for (const l of alvo) {
        const antes = { ...l };
        Object.assign(l, this.patch);
        GATILHOS[this.nome]?.(antes, l, this.banco);
      }
      return this.fim(alvo);
    }
    if (this.op === "delete") {
      const alvo = t.filter((l) => this.casa(l));
      for (const l of alvo) t.splice(t.indexOf(l), 1);
      CASCATAS[this.nome]?.(alvo, this.banco);
      return this.fim(alvo);
    }
    let lista = t.filter((l) => this.casa(l));
    for (const o of [...this.ordem].reverse()) {
      lista = [...lista].sort((a, b) => (o.asc ? 1 : -1) * comparar(a[o.col], b[o.col]));
    }
    const total = lista.length;
    if (this.faixa) lista = lista.slice(this.faixa[0], this.faixa[1] + 1);
    if (this.teto !== null) lista = lista.slice(0, this.teto);
    if (this.soCabeca) return { data: null, error: null, count: total };
    const r = this.fim(lista);
    return { ...r, count: this.comContagem ? total : null };
  }

  private fim(lista: Linha[]): Resultado {
    const copia = lista.map((l) => structuredClone(l));
    if (this.op !== "select" && !this.devolver) return { data: null, error: null, count: null };
    if (this.umSo) {
      if (copia.length > 1 || (this.umSo === "single" && copia.length === 0)) {
        return { data: null, error: { code: "PGRST116", message: "não é exatamente uma linha" }, count: null };
      }
      return { data: copia[0] ?? null, error: null, count: null };
    }
    return { data: copia, error: null, count: null };
  }
}

/** A marca do documento: HMAC com o sal da organização (nunca o hash cru, como no SQL). */
const marcaDoDoc = (docHash: string) => createHmac("sha256", "sal-do-banco-falso").update(docHash).digest("hex");

// ── Imitações das funções do banco (mesma regra do SQL) ──────────────────

const cifra = (s: string) => `\\x${Buffer.from(`ENC:${s}`).toString("hex")}`;
const decifra = (s: string) => {
  const hex = s.replace(/^\\x/, "");
  const t = Buffer.from(hex, "hex").toString();
  return t.startsWith("ENC:") ? t.slice(4) : null;
};

const ehMkt = (t: string) => t === "mkt" || t.startsWith("mkt:");

const FUNCOES_PADRAO: Record<string, FuncaoRpc> = {
  fn_encrypt_oauth: (a) => cifra(String(a.plaintext)),
  fn_decrypt_oauth: (a) => decifra(String(a.ciphertext)),
  encrypt_cpf: (a) => cifra(`CPF:${String(a.p_plaintext)}`),
  decrypt_cpf: () => {
    throw new Error("decrypt_cpf não pode ser chamada pela integração");
  },
  fn_titular_apagado_a_pedido: () => false,
  fn_bling_documento_marcado: (a, b) =>
    b.linhas("bling_marcas", (m) => m.organization_id === a.p_org && m.marca_doc === marcaDoDoc(String(a.p_doc_hash))).length > 0,
  fn_bling_reservar_token: (a, b) => {
    const l = b.tabela("bling_instalacao")[0] as Linha;
    const agora = Date.now();
    if (Date.parse(String(l.janela_inicio)) < agora - 60_000) {
      l.janela_inicio = new Date(agora).toISOString();
      l.chamadas_token = 1;
      return true;
    }
    if (Number(l.chamadas_token) < Number(a.p_teto)) {
      l.chamadas_token = Number(l.chamadas_token) + 1;
      return true;
    }
    return null;
  },
  fn_bling_regravar_marcacoes: (a, b) => {
    const c = b.linhas("contacts", (l) => l.id === a.p_contato && l.organization_id === a.p_org && l.is_anonymized !== true)[0];
    if (!c) return false;
    const atuais = ((c.tags as string[] | null) ?? []).filter(ehMkt).sort();
    const novas = [...new Set(((a.p_novas as string[] | null) ?? []).filter(ehMkt))].sort();
    if (JSON.stringify(atuais) === JSON.stringify(novas)) return false;
    c.tags = [...new Set([...((c.tags as string[] | null) ?? []).filter((t) => !ehMkt(t)), ...novas])].sort();
    c.updated_at = new Date().toISOString();
    return true;
  },
  fn_contato_anotar_campos: (a, b) => {
    const c = b.linhas("contacts", (l) => l.id === a.p_contato && l.organization_id === a.p_org && l.is_anonymized !== true)[0];
    if (!c) return null;
    const atual = { ...((c.custom_fields as Linha | null) ?? {}) };
    for (const k of (a.p_remover as string[] | null) ?? []) delete atual[k];
    c.custom_fields = { ...atual, ...(a.p_campos as Linha) };
    return c.custom_fields;
  },
};

/** O gatilho `trg_bling_ao_anonimizar` e a cascata de LGPD em `orders` (a parte que importa aqui). */
const GATILHOS: Record<string, (antes: Linha, depois: Linha, b: BancoFalsoDoBling) => void> = {
  contacts: (antes, depois, b) => {
    if (antes.is_anonymized || !depois.is_anonymized) return;
    for (const comp of b.linhas("bling_compradores", (l) => l.contact_id === depois.id && l.organization_id === depois.organization_id)) {
      if (comp.doc_tipo === "cpf" || comp.doc_tipo === "cnpj") {
        b.inserir("bling_marcas", { organization_id: depois.organization_id, sal: "sal", marca_doc: marcaDoDoc(String(comp.doc_hash)) });
      }
      const contatos = b.linhas("bling_comprador_contatos", (cc) => cc.comprador_id === comp.id).map((cc) => cc.bling_contato_id);
      const pedidos = b.tabela("bling_pedidos");
      for (const p of [...pedidos]) {
        if (p.organization_id === depois.organization_id && (p.comprador_id === comp.id || p.doc_hash === comp.doc_hash || contatos.includes(p.bling_contato_id))) {
          pedidos.splice(pedidos.indexOf(p), 1);
        }
      }
      Object.assign(comp, {
        doc_hash: `apagado:${String(comp.id)}`,
        doc_tipo: "apagado",
        cpf_hash: null,
        cpf_cifrado: null,
        cnpj: null,
        nome: null,
        dados: {},
        agregados: {},
        ignorado: true,
        ignorado_para_sempre: true,
        ignorado_motivo: "anonimizado",
        ignorado_em: new Date().toISOString(),
      });
    }
    for (const o of b.linhas("orders", (l) => l.contact_id === depois.id)) o.is_anonymized = true;
  },
};

/** `on delete set null` das FKs para `contacts`. */
const CASCATAS: Record<string, (apagadas: Linha[], b: BancoFalsoDoBling) => void> = {
  contacts: (apagadas, b) => {
    const ids = new Set(apagadas.map((l) => l.id));
    for (const t of ["bling_compradores", "orders", "crm_leads", "crm_lead_activities"]) {
      for (const l of b.tabela(t)) if (ids.has(l.contact_id)) l.contact_id = null;
    }
  },
};

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
