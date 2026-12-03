/**
 * BLING SIMULADO (MP1). Nunca a conta real: este dublê responde a API v3 do
 * Bling no que a integração lê, com OAuth, revogação, paginação, filtros de
 * data e de alteração, 404, 429 por segundo e por dia.
 *
 * É um `fetch` (Request → Response) para os testes de unidade e, com
 * `servirBlingSimulado`, um servidor HTTP de verdade para o e2e.
 *
 * Toda chamada guarda os cabeçalhos: o critério 226 confere `enable-jwt: 1`
 * em todas. A data de alteração do pedido sobe quando a situação ou o contato
 * mudam: é o MODELO do simulado, não uma medida do Bling real (que o PR
 * declara como não medida).
 */
import { createServer, type Server } from "node:http";

export interface PedidoSimulado {
  id: number;
  numero?: number;
  numeroLoja?: string;
  data: string;
  total: number;
  totalProdutos?: number;
  contatoId: number;
  situacaoId: number;
  lojaId: number;
  alteradoEm: string;
  itens?: { produtoId: number; descricao: string; quantidade: number; valor: number }[];
  frete?: number;
  desconto?: number;
  intermediadorCnpj?: string;
}

export interface ContatoSimulado {
  id: number;
  nome: string;
  fantasia?: string;
  tipo: "F" | "J" | "E";
  numeroDocumento?: string;
  telefone?: string;
  celular?: string;
  email?: string;
  uf?: string;
  municipio?: string;
  bairro?: string;
  endereco?: string;
  cep?: string;
  alteradoEm: string;
}

export interface ChamadaRegistrada {
  metodo: string;
  caminho: string;
  query: Record<string, string[]>;
  cabecalhos: Record<string, string>;
  corpo: string;
}

type Falha = "timeout" | "429" | "500" | "invalid_grant" | "invalid_client";

export interface OpcoesDoSimulado {
  empresaId?: string;
  clientId?: string;
  clientSecret?: string;
  /** Para onde o `/oauth/authorize` volta (o callback do CRM). */
  callback?: string;
  agora?: () => Date;
}

const SITUACOES_PADRAO = [
  { id: 6, nome: "Em aberto", idHerdado: 0 },
  { id: 9, nome: "Atendido", idHerdado: 0 },
  { id: 12, nome: "Cancelado", idHerdado: 0 },
  { id: 15, nome: "Em andamento", idHerdado: 0 },
  { id: 18, nome: "Venda Agenciada", idHerdado: 0 },
  { id: 21, nome: "Em digitação", idHerdado: 0 },
  { id: 24, nome: "Verificado", idHerdado: 0 },
  { id: 834635, nome: "Em devolução", idHerdado: 9 },
];

const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });

let seq = 0;
const novoToken = (prefixo: string) => `${prefixo}.${"x".repeat(40)}.${++seq}.${Math.random().toString(36).slice(2)}`;

export class BlingSimulado {
  empresaId: string;
  clientId: string;
  clientSecret: string;
  callback: string;
  agora: () => Date;
  readonly chamadas: ChamadaRegistrada[] = [];
  readonly pedidos = new Map<number, PedidoSimulado>();
  readonly contatos = new Map<number, ContatoSimulado>();
  canais: { id: number; descricao: string; tipo: string; situacao: number }[] = [];
  tiposDeCanal: { nome: string; tipo: string; agrupador: number }[] = [
    { nome: "Mercado Livre", tipo: "MercadoLivre", agrupador: 3 },
    { nome: "Shopee", tipo: "Shopee", agrupador: 3 },
    { nome: "Amazon", tipo: "Amazon", agrupador: 3 },
    { nome: "Magalu", tipo: "MagazineLuiza", agrupador: 3 },
    { nome: "Netshoes", tipo: "Netshoes", agrupador: 3 },
    { nome: "Loja Virtual", tipo: "LojaVirtual", agrupador: 1 },
  ];
  situacoes = [...SITUACOES_PADRAO];
  produtos = new Map<number, { id: number; nome: string; categoriaId: number | null; paiId?: number }>();
  categorias = new Map<number, string>();
  consumidorFinalId: number | null = null;
  /** Tokens válidos: token → conta (empresa) e validade. */
  readonly acessos = new Map<string, { empresa: string; expira: number }>();
  readonly renovacoes = new Map<string, string>();
  readonly revogados: { token: string; dica: string; revokeAction: string | null }[] = [];
  readonly codigos = new Map<string, string>();
  /** Falhas injetadas no `/oauth/token` (uma por chamada, em ordem). */
  falhasDoToken: Falha[] = [];
  /** 429 injetados na API: `second` ou `day`, um por chamada. */
  falhasDaApi: ("second" | "day")[] = [];
  /** 429 diário permanente até ser desligado. */
  limiteDiario = false;
  /** Chamado depois de servir cada página da listagem de pedidos. */
  aoServirPagina?: (pagina: number, query: Record<string, string[]>) => void;
  chamadasAoToken = 0;
  /** Atraso do `/oauth/token` (para provar duas renovações simultâneas). */
  atrasoDoTokenMs = 0;

  constructor(op: OpcoesDoSimulado = {}) {
    this.empresaId = op.empresaId ?? "998877";
    this.clientId = op.clientId ?? "cliente-simulado";
    this.clientSecret = op.clientSecret ?? "segredo-simulado";
    this.callback = op.callback ?? "http://localhost:3000/api/v1/integrations/bling/callback";
    this.agora = op.agora ?? (() => new Date());
  }

  // ── Montagem dos dados ──────────────────────────────────────────────────
  contato(c: Omit<ContatoSimulado, "alteradoEm"> & { alteradoEm?: string }): ContatoSimulado {
    const linha = { alteradoEm: this.agora().toISOString(), ...c };
    this.contatos.set(c.id, linha);
    return linha;
  }

  pedido(p: Omit<PedidoSimulado, "alteradoEm"> & { alteradoEm?: string }): PedidoSimulado {
    const linha = { alteradoEm: this.agora().toISOString(), ...p };
    this.pedidos.set(p.id, linha);
    return linha;
  }

  /** Muda a situação (ou o contato) e sobe a data de alteração: o modelo do simulado. */
  alterarPedido(id: number, patch: Partial<Pick<PedidoSimulado, "situacaoId" | "contatoId" | "lojaId" | "data" | "total">>): void {
    const p = this.pedidos.get(id);
    if (!p) throw new Error(`pedido ${id} não existe no simulado`);
    Object.assign(p, patch, { alteradoEm: this.agora().toISOString() });
  }

  /** Emite um `code` para o `/oauth/token` (o que o `authorize` faria). */
  emitirCodigo(empresa = this.empresaId): string {
    const code = `code-${++seq}`;
    this.codigos.set(code, empresa);
    return code;
  }

  /** Um par de tokens já emitido (para montar uma conexão nos testes). */
  emitirTokens(empresa = this.empresaId, validadeS = 21600): { acesso: string; renovacao: string } {
    const acesso = novoToken("acesso");
    const renovacao = novoToken("renova");
    this.acessos.set(acesso, { empresa, expira: this.agora().getTime() + validadeS * 1000 });
    this.renovacoes.set(renovacao, empresa);
    return { acesso, renovacao };
  }

  chamadasDaApi(): ChamadaRegistrada[] {
    return this.chamadas.filter((c) => c.caminho.startsWith("/Api/v3/") && !c.caminho.includes("/oauth/"));
  }

  // ── O fetch ─────────────────────────────────────────────────────────────
  readonly fetch = async (entrada: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const req = new Request(entrada, init);
    const url = new URL(req.url);
    const corpo = req.method === "GET" ? "" : await req.text();
    const query: Record<string, string[]> = {};
    url.searchParams.forEach((v, k) => (query[k] ??= []).push(v));
    const cabecalhos: Record<string, string> = {};
    req.headers.forEach((v, k) => (cabecalhos[k.toLowerCase()] = v));
    this.chamadas.push({ metodo: req.method, caminho: url.pathname, query, cabecalhos, corpo });
    const caminho = url.pathname;

    if (caminho === "/Api/v3/oauth/authorize") {
      const code = this.emitirCodigo();
      const volta = new URL(this.callback);
      volta.searchParams.set("code", code);
      volta.searchParams.set("state", url.searchParams.get("state") ?? "");
      return new Response(null, { status: 302, headers: { location: volta.toString() } });
    }
    if (caminho === "/Api/v3/oauth/token") return this.token(cabecalhos, corpo);
    if (caminho === "/oauth/revoke") {
      const p = new URLSearchParams(corpo);
      const token = p.get("token") ?? "";
      this.revogados.push({ token, dica: p.get("token_type_hint") ?? "", revokeAction: p.get("revoke_action") });
      this.acessos.delete(token);
      this.renovacoes.delete(token);
      return new Response(null, { status: 200 });
    }
    if (!caminho.startsWith("/Api/v3/")) return json({ error: { type: "RESOURCE_NOT_FOUND" } }, 404);

    // API: token, 429 e roteamento.
    const bearer = (cabecalhos["authorization"] ?? "").replace(/^Bearer /, "");
    const acesso = this.acessos.get(bearer);
    if (!acesso || acesso.expira <= this.agora().getTime()) return json({ error: { type: "invalid_token" } }, 401);
    if (this.limiteDiario) return json({ error: { type: "TOO_MANY_REQUESTS", period: "day" } }, 429);
    const f = this.falhasDaApi.shift();
    if (f) return json({ error: { type: "TOO_MANY_REQUESTS", period: f } }, 429);
    return this.api(caminho.slice("/Api/v3".length), url.searchParams, acesso.empresa);
  };

  private async token(cabecalhos: Record<string, string>, corpo: string): Promise<Response> {
    this.chamadasAoToken += 1;
    if (this.atrasoDoTokenMs > 0) await new Promise((r) => setTimeout(r, this.atrasoDoTokenMs));
    const falha = this.falhasDoToken.shift();
    if (falha === "timeout") return new Promise<Response>(() => undefined);
    if (falha === "429") return json({ error: { type: "TOO_MANY_REQUESTS", period: "second" } }, 429);
    if (falha === "500") return json({ error: { type: "SERVER_ERROR" } }, 500);
    if (falha === "invalid_grant" || falha === "invalid_client") return json({ error: falha }, 400);
    const basic = Buffer.from((cabecalhos["authorization"] ?? "").replace(/^Basic /, ""), "base64").toString();
    if (basic !== `${this.clientId}:${this.clientSecret}`) return json({ error: "invalid_client" }, 401);
    const p = new URLSearchParams(corpo);
    let empresa: string | undefined;
    if (p.get("grant_type") === "authorization_code") {
      empresa = this.codigos.get(p.get("code") ?? "");
      this.codigos.delete(p.get("code") ?? "");
    } else if (p.get("grant_type") === "refresh_token") {
      empresa = this.renovacoes.get(p.get("refresh_token") ?? "");
      if (empresa) this.renovacoes.delete(p.get("refresh_token") ?? "");
    }
    if (!empresa) return json({ error: "invalid_grant" }, 400);
    const t = this.emitirTokens(empresa);
    return json({ access_token: t.acesso, refresh_token: t.renovacao, expires_in: 21600, token_type: "Bearer" });
  }

  private contatoDoPedido(p: PedidoSimulado) {
    const c = this.contatos.get(p.contatoId);
    return { id: p.contatoId, nome: c?.nome ?? "", tipoPessoa: c?.tipo ?? "F", numeroDocumento: c?.numeroDocumento ?? "" };
  }

  private pedidoDaListagem(p: PedidoSimulado) {
    return {
      id: p.id,
      numero: p.numero ?? p.id,
      numeroLoja: p.numeroLoja ?? `L${p.id}`,
      data: p.data,
      total: p.total,
      totalProdutos: p.totalProdutos ?? p.total,
      contato: this.contatoDoPedido(p),
      situacao: { id: p.situacaoId, valor: 0 },
      loja: { id: p.lojaId },
    };
  }

  private api(caminho: string, q: URLSearchParams, empresa: string): Response {
    // A conta do token responde por si; os DADOS montados são só da conta principal.
    if (caminho === "/empresas/me/dados-basicos") return json({ data: { id: empresa, nome: `Loja ${empresa}`, cnpj: "", email: "" } });
    if (empresa !== this.empresaId) return json({ data: [] });
    const pagina = Number(q.get("pagina") ?? "1");
    const limite = Number(q.get("limite") ?? "100");
    const paginar = <T,>(lista: T[]) => lista.slice((pagina - 1) * limite, pagina * limite);
    const brasilia = (s: string) => new Date(`${s.replace(" ", "T")}-03:00`).getTime();

    if (caminho === "/empresas/me/dados-basicos") return json({ data: { id: empresa, nome: "Loja Simulada", cnpj: "", email: "" } });
    if (caminho === "/pedidos/vendas") {
      let lista = [...this.pedidos.values()];
      const di = q.get("dataInicial"), df = q.get("dataFinal");
      if (di) lista = lista.filter((p) => p.data >= di);
      if (df) lista = lista.filter((p) => p.data <= df);
      const ai = q.get("dataAlteracaoInicial"), af = q.get("dataAlteracaoFinal");
      if (ai) lista = lista.filter((p) => Date.parse(p.alteradoEm) >= brasilia(ai));
      if (af) lista = lista.filter((p) => Date.parse(p.alteradoEm) <= brasilia(af));
      lista.sort((a, b) => b.id - a.id);
      const saida = paginar(lista).map((p) => this.pedidoDaListagem(p));
      const resposta = json({ data: saida });
      this.aoServirPagina?.(pagina, Object.fromEntries([...q.keys()].map((k) => [k, q.getAll(k)])));
      return resposta;
    }
    let m = caminho.match(/^\/pedidos\/vendas\/(\d+)$/);
    if (m) {
      const p = this.pedidos.get(Number(m[1]));
      if (!p) return json({ error: { type: "RESOURCE_NOT_FOUND" } }, 404);
      return json({
        data: {
          ...this.pedidoDaListagem(p),
          itens: (p.itens ?? []).map((i) => ({ descricao: i.descricao, quantidade: i.quantidade, valor: i.valor, produto: { id: i.produtoId } })),
          transporte: { frete: p.frete ?? 0 },
          desconto: { valor: p.desconto ?? 0, unidade: "REAL" },
          intermediador: { cnpj: p.intermediadorCnpj ?? "", nomeUsuario: "vendedor" },
        },
      });
    }
    if (caminho === "/contatos/consumidor-final") {
      return this.consumidorFinalId === null ? json({ error: { type: "RESOURCE_NOT_FOUND" } }, 404) : json({ data: { id: this.consumidorFinalId } });
    }
    if (caminho === "/contatos") {
      let lista = [...this.contatos.values()];
      const ai = q.get("dataAlteracaoInicial"), af = q.get("dataAlteracaoFinal");
      if (ai) lista = lista.filter((c) => Date.parse(c.alteradoEm) >= brasilia(ai));
      if (af) lista = lista.filter((c) => Date.parse(c.alteradoEm) <= brasilia(af));
      lista.sort((a, b) => a.id - b.id);
      return json({ data: paginar(lista).map((c) => ({ id: c.id, nome: c.nome, numeroDocumento: c.numeroDocumento ?? "" })) });
    }
    m = caminho.match(/^\/contatos\/(\d+)$/);
    if (m) {
      const c = this.contatos.get(Number(m[1]));
      if (!c) return json({ error: { type: "RESOURCE_NOT_FOUND" } }, 404);
      return json({
        data: {
          id: c.id,
          nome: c.nome,
          fantasia: c.fantasia ?? "",
          tipo: c.tipo,
          numeroDocumento: c.numeroDocumento ?? "",
          telefone: c.telefone ?? "",
          celular: c.celular ?? "",
          email: c.email ?? "",
          endereco: { geral: { endereco: c.endereco ?? "", numero: "", complemento: "", bairro: c.bairro ?? "", cep: c.cep ?? "", municipio: c.municipio ?? "", uf: c.uf ?? "" } },
        },
      });
    }
    if (caminho === "/canais-venda") return json({ data: paginar(this.canais) });
    if (caminho === "/canais-venda/tipos") return json({ data: this.tiposDeCanal });
    m = caminho.match(/^\/canais-venda\/(\d+)$/);
    if (m) {
      const c = this.canais.find((x) => x.id === Number(m?.[1]));
      return c ? json({ data: c }) : json({ error: { type: "RESOURCE_NOT_FOUND" } }, 404);
    }
    if (caminho === "/situacoes/modulos") return json({ data: [{ id: 98310, nome: "Vendas" }, { id: 98309, nome: "Compras" }] });
    if (caminho === "/situacoes/modulos/98310") return json({ data: this.situacoes });
    m = caminho.match(/^\/produtos\/(\d+)$/);
    if (m) {
      const p = this.produtos.get(Number(m[1]));
      if (!p) return json({ error: { type: "RESOURCE_NOT_FOUND" } }, 404);
      return json({
        data: {
          id: p.id,
          nome: p.nome,
          formato: p.paiId ? "S" : "S",
          categoria: { id: p.categoriaId ?? 0 },
          ...(p.paiId ? { variacao: { nome: "Cor:Azul", produtoPai: { id: p.paiId } } } : {}),
        },
      });
    }
    if (caminho === "/categorias/produtos") {
      return json({ data: paginar([...this.categorias.entries()].map(([id, descricao]) => ({ id, descricao }))) });
    }
    return json({ error: { type: "RESOURCE_NOT_FOUND" } }, 404);
  }
}

/** Sobe o simulado num servidor HTTP de verdade (e2e). */
export async function servirBlingSimulado(sim: BlingSimulado, porta: number): Promise<Server> {
  const servidor = createServer(async (req, res) => {
    const pedacos: Buffer[] = [];
    for await (const p of req) pedacos.push(p as Buffer);
    const corpo = Buffer.concat(pedacos);
    const cabecalhos = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") cabecalhos.set(k, v);
    const r = await sim.fetch(`http://127.0.0.1:${porta}${req.url}`, {
      method: req.method,
      headers: cabecalhos,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : corpo,
    });
    res.statusCode = r.status;
    r.headers.forEach((v, k) => res.setHeader(k, v));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise<void>((ok) => servidor.listen(porta, "127.0.0.1", ok));
  return servidor;
}
