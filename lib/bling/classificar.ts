/**
 * Classificação dos compradores dos marketplaces (MP1, D7). PURA: nenhuma
 * leitura de banco ou de rede. Quem chama monta a entrada a partir de
 * `bling_pedidos` (a fonte única) e do mapa e das situações ATUAIS.
 *
 * A classificação é POR FICHA (contato): soma os compradores ligados a ela.
 */
import { SITUACAO, NOME_EM_DEVOLUCAO } from "./constantes";
import type { TipoDeDocumento } from "./documento";

// ── Canais ────────────────────────────────────────────────────────────────

export const MARKETPLACES = ["ml", "shopee", "amazon", "magalu", "outro"] as const;
export type Marketplace = (typeof MARKETPLACES)[number];
export type CanalDaLoja = Marketplace | "loja_propria" | "ignorar" | "pendente";

export const ROTULO_DO_MARKETPLACE: Record<Marketplace, string> = {
  ml: "Mercado Livre",
  shopee: "Shopee",
  amazon: "Amazon",
  magalu: "Magalu",
  outro: "Outro",
};

export function ehMarketplace(canal: CanalDaLoja | undefined): canal is Marketplace {
  return canal !== undefined && (MARKETPLACES as readonly string[]).includes(canal);
}

const semAcento = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * Canal sugerido para uma loja (D6), pelo `tipo` do canal de venda e pelo
 * `agrupador` desse tipo (3 = Marketplace). Loja 0 (sem loja) nasce Ignorar.
 */
export function canalSugerido(entrada: {
  lojaId: number;
  tipo?: string | null;
  descricao?: string | null;
  agrupador?: number | null;
}): CanalDaLoja {
  if (entrada.lojaId === 0) return "ignorar";
  const t = semAcento(`${entrada.tipo ?? ""}`);
  if (t.includes("mercadolivre") || t.includes("mercadolibre")) return "ml";
  if (t.includes("shopee")) return "shopee";
  if (t.includes("amazon")) return "amazon";
  if (t.includes("magalu") || t.includes("magazineluiza")) return "magalu";
  if (entrada.agrupador === 3) return "outro";
  return "loja_propria";
}

// ── Situações ─────────────────────────────────────────────────────────────

export interface SituacaoDaConta {
  id: number;
  nome: string;
  idHerdado?: number | null;
}

export interface ConfigDaClassificacao {
  situacoes: readonly SituacaoDaConta[];
  /** Marcação do Luciano na tela: id da situação → conta ou não. Vence tudo. */
  marcadas: Readonly<Record<string, boolean>>;
  mapaLojas: Readonly<Record<string, CanalDaLoja>>;
  nomesDasLojas?: Readonly<Record<string, string>>;
  faixas: { ticketBaixo: number; ticketAlto: number };
  /** "Hoje" em America/Sao_Paulo, AAAA-MM-DD. */
  hoje: string;
}

function ehEmDevolucao(s: SituacaoDaConta | undefined): boolean {
  return s !== undefined && semAcento(s.nome) === semAcento(NOME_EM_DEVOLUCAO);
}

/** A situação padrão a que uma personalizada chega pelo `idHerdado` (com teto contra ciclo). */
function situacaoBase(id: number, cfg: ConfigDaClassificacao): number {
  let atual = id;
  for (let i = 0; i < 10; i++) {
    if ((Object.values(SITUACAO) as number[]).includes(atual)) return atual;
    const s = cfg.situacoes.find((x) => x.id === atual);
    if (!s || s.idHerdado == null || s.idHerdado === atual) return atual;
    atual = s.idHerdado;
  }
  return atual;
}

/**
 * A situação conta como compra? Precedência (D7): (1) a marcação na tela;
 * (2) as regras explícitas (Atendido e Verificado contam; Em devolução não);
 * (3) o `idHerdado`. As padrão sem regra explícita não contam.
 */
export function situacaoConta(situacaoId: number | null, cfg: ConfigDaClassificacao): boolean {
  if (situacaoId == null) return false;
  const marcada = cfg.marcadas[String(situacaoId)];
  if (typeof marcada === "boolean") return marcada;
  const s = cfg.situacoes.find((x) => x.id === situacaoId);
  if (ehEmDevolucao(s)) return false;
  if (situacaoId === SITUACAO.ATENDIDO || situacaoId === SITUACAO.VERIFICADO) return true;
  const base = situacaoBase(situacaoId, cfg);
  if (base === situacaoId) return false;
  return situacaoConta(base, { ...cfg, marcadas: {} });
}

export type StatusDoPedido = "pending" | "paid" | "cancelled" | "fulfilled" | "refunded";

/** Tradução para `orders.status` (D7). `paid` só para o que conta e não está atendido. */
export function statusDoPedido(
  p: { situacaoId: number | null; excluido: boolean },
  cfg: ConfigDaClassificacao,
): StatusDoPedido {
  if (p.excluido) return "cancelled";
  const s = cfg.situacoes.find((x) => x.id === p.situacaoId);
  if (ehEmDevolucao(s)) return "refunded";
  const base = p.situacaoId == null ? null : situacaoBase(p.situacaoId, cfg);
  if (base === SITUACAO.CANCELADO) return "cancelled";
  if (!situacaoConta(p.situacaoId, cfg)) return "pending";
  return base === SITUACAO.ATENDIDO ? "fulfilled" : "paid";
}

// ── Pedido ────────────────────────────────────────────────────────────────

export interface PedidoParaClassificar {
  id: number;
  /** AAAA-MM-DD. */
  data: string;
  total: number;
  situacaoId: number | null;
  lojaId: number;
  excluido: boolean;
  contatoNome?: string | null;
  /** UF do `endereco.geral` do contato do Bling deste pedido. */
  uf?: string | null;
  /** Nomes de produto e famílias, quando o detalhe já foi lido. */
  produtos?: readonly string[];
  familias?: readonly string[];
}

/** O pedido conta: situação que conta, total > 0, não excluído e loja de marketplace. */
export function pedidoConta(p: PedidoParaClassificar, cfg: ConfigDaClassificacao): boolean {
  if (p.excluido || !(p.total > 0)) return false;
  if (!ehMarketplace(cfg.mapaLojas[String(p.lojaId)])) return false;
  return situacaoConta(p.situacaoId, cfg);
}

/** `total_cents = round(total × 100)`, sem o erro de ponto flutuante (160,65 → 16065). */
export function centavos(total: number): number {
  return Math.round(Number((total * 100).toFixed(4)));
}

/** `ordered_at` = data do pedido às 12h em America/Sao_Paulo (sem horário de verão desde 2019). */
export function horaDoPedido(data: string): string {
  return `${data}T12:00:00-03:00`;
}

// ── Ficha ─────────────────────────────────────────────────────────────────

export interface CompradorParaClassificar {
  docTipo: TipoDeDocumento | "apagado";
  pessoa: "F" | "J" | "E" | null;
  pedidos: readonly PedidoParaClassificar[];
}

export interface FichaParaClassificar {
  compradores: readonly CompradorParaClassificar[];
  /** A ficha tem telefone ou e-mail real (D7, `com-contato`). */
  temContato: boolean;
  apelido?: string | null;
  emailRepasse?: string | null;
}

export interface CamposDaFicha {
  bling_total_gasto: number;
  bling_compras: number;
  bling_pedidos: number;
  bling_ticket_medio: number;
  bling_primeira_compra: string;
  bling_ultima_compra: string;
  bling_marketplaces: string[];
  bling_contas: string;
  bling_produtos: string;
  bling_apelido?: string;
  bling_email_repasse?: string;
}

export const CHAVES_DOS_CAMPOS = [
  "bling_total_gasto",
  "bling_compras",
  "bling_pedidos",
  "bling_ticket_medio",
  "bling_primeira_compra",
  "bling_ultima_compra",
  "bling_marketplaces",
  "bling_contas",
  "bling_produtos",
  "bling_apelido",
  "bling_email_repasse",
] as const;

export interface ClassificacaoDaFicha {
  /** Tem ao menos 1 compra que conta. */
  conta: boolean;
  /** Tem ao menos 1 comprador com documento válido. */
  documentoValido: boolean;
  compras: number;
  pedidos: number;
  gasto: number;
  ticket: number;
  primeira: string | null;
  ultima: string | null;
  nome: string | null;
  uf: string | null;
  canais: Marketplace[];
  /** Marcações SEM `mkt:vip` (o VIP depende de todas as fichas). */
  marcacoes: string[];
  /** Campos "(Bling)"; `null` = limpar todos. */
  campos: CamposDaFicha | null;
}

function diasEntre(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86_400_000);
}

function recencia(ultima: string, hoje: string): string {
  const d = diasEntre(ultima, hoje);
  if (d <= 90) return "mkt:ate-90d";
  if (d <= 180) return "mkt:91-180d";
  if (d <= 365) return "mkt:181-365d";
  return "mkt:mais-de-1-ano";
}

function faixaDoTicket(ticket: number, f: ConfigDaClassificacao["faixas"]): string {
  if (ticket <= f.ticketBaixo) return `mkt:ticket-ate-${f.ticketBaixo}`;
  if (ticket < f.ticketAlto) return `mkt:ticket-${f.ticketBaixo}-${f.ticketAlto}`;
  return `mkt:ticket-${f.ticketAlto}-mais`;
}

const MARCA_DO_DOCUMENTO: Partial<Record<TipoDeDocumento, string>> = {
  sem_documento: "mkt:sem-documento",
  doc_invalido: "mkt:doc-invalido",
  estrangeiro: "mkt:estrangeiro",
};

/** Família normalizada: minúsculas, sem acento, hífens, até 30 caracteres. */
export function familiaPadrao(nomeDaCategoria: string | null | undefined): string {
  const n = (nomeDaCategoria ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30)
    .replace(/-+$/g, "");
  return n === "" ? "sem-categoria" : n;
}

function maisFrequentes(itens: readonly string[], teto: number): string[] {
  const conta = new Map<string, number>();
  for (const i of itens) conta.set(i, (conta.get(i) ?? 0) + 1);
  return [...conta.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, teto)
    .map(([k]) => k);
}

const arred = (n: number) => Math.round(n * 100) / 100;

export function classificarFicha(ficha: FichaParaClassificar, cfg: ConfigDaClassificacao): ClassificacaoDaFicha {
  const marcacoes = new Set<string>(["mkt"]);
  for (const c of ficha.compradores) {
    const pessoa = c.docTipo === "cpf" ? "F" : c.docTipo === "cnpj" ? "J" : c.pessoa;
    if (pessoa === "F") marcacoes.add("mkt:pf");
    if (pessoa === "J") marcacoes.add("mkt:pj");
    const m = c.docTipo === "apagado" ? undefined : MARCA_DO_DOCUMENTO[c.docTipo];
    if (m) marcacoes.add(m);
  }
  const documentoValido = ficha.compradores.some((c) => c.docTipo === "cpf" || c.docTipo === "cnpj");

  const todos = ficha.compradores.flatMap((c) => c.pedidos);
  const contam = todos.filter((p) => pedidoConta(p, cfg));

  // Nome e UF: o pedido de maior data e, no empate, de maior id.
  const maisRecente = (lista: readonly PedidoParaClassificar[]) =>
    [...lista].sort((a, b) => (a.data === b.data ? b.id - a.id : a.data < b.data ? 1 : -1))[0];
  const referencia = maisRecente(contam.length > 0 ? contam : todos);
  const nome = referencia?.contatoNome ?? null;
  const uf = referencia?.uf ? referencia.uf.trim().toUpperCase() : null;

  if (contam.length === 0) {
    return {
      conta: false,
      documentoValido,
      compras: 0,
      pedidos: 0,
      gasto: 0,
      ticket: 0,
      primeira: null,
      ultima: null,
      nome,
      uf,
      canais: [],
      marcacoes: ["mkt", "mkt:sem-compra"],
      campos: null,
    };
  }

  const dias = [...new Set(contam.map((p) => p.data))].sort();
  const compras = dias.length;
  const gasto = arred(contam.reduce((s, p) => s + p.total, 0));
  const ticket = arred(gasto / compras);
  const primeira = dias[0] as string;
  const ultima = dias[dias.length - 1] as string;
  const canais = MARKETPLACES.filter((m) => contam.some((p) => cfg.mapaLojas[String(p.lojaId)] === m));

  if (documentoValido) marcacoes.add(compras >= 2 ? "mkt:recorrente" : "mkt:unico");
  for (const c of canais) marcacoes.add(`mkt:${c}`);
  marcacoes.add(recencia(ultima, cfg.hoje));
  marcacoes.add(faixaDoTicket(ticket, cfg.faixas));
  if (uf && /^[A-Z]{2}$/.test(uf)) marcacoes.add(`mkt:uf-${uf.toLowerCase()}`);
  marcacoes.add(ficha.temContato ? "mkt:com-contato" : "mkt:sem-contato");
  for (const f of maisFrequentes(contam.flatMap((p) => p.familias ?? []), 4)) marcacoes.add(`mkt:f-${f}`);

  const nomesDasLojas = cfg.nomesDasLojas ?? {};
  const contas = [...new Set(contam.map((p) => nomesDasLojas[String(p.lojaId)] ?? `Loja ${p.lojaId}`))].sort();

  const campos: CamposDaFicha = {
    bling_total_gasto: gasto,
    bling_compras: compras,
    bling_pedidos: contam.length,
    bling_ticket_medio: ticket,
    bling_primeira_compra: primeira,
    bling_ultima_compra: ultima,
    bling_marketplaces: canais.map((c) => ROTULO_DO_MARKETPLACE[c]),
    bling_contas: contas.join(", "),
    bling_produtos: maisFrequentes(contam.flatMap((p) => p.produtos ?? []), 5).join(", "),
  };
  if (ficha.apelido) campos.bling_apelido = ficha.apelido;
  if (ficha.emailRepasse) campos.bling_email_repasse = ficha.emailRepasse;

  return {
    conta: true,
    documentoValido,
    compras,
    pedidos: contam.length,
    gasto,
    ticket,
    primeira,
    ultima,
    nome,
    uf,
    canais,
    marcacoes: [...marcacoes].sort(),
    campos,
  };
}

/**
 * VIP (D7): entre as fichas com documento válido e ao menos 1 compra, por gasto,
 * os primeiros `ceil(10%)` mais quem empata com o último. Só com 20 ou mais.
 */
export function fichasVip(fichas: readonly { id: string; gasto: number; documentoValido: boolean; conta: boolean }[]): Set<string> {
  const elegiveis = fichas.filter((f) => f.documentoValido && f.conta).sort((a, b) => b.gasto - a.gasto);
  if (elegiveis.length < 20) return new Set();
  const vagas = Math.ceil(elegiveis.length * 0.1);
  const corte = elegiveis[vagas - 1]?.gasto ?? Infinity;
  return new Set(elegiveis.filter((f) => f.gasto >= corte).map((f) => f.id));
}

/** Marcações finais da ficha, com o VIP. */
export function marcacoesComVip(c: ClassificacaoDaFicha, vip: boolean): string[] {
  return vip && c.conta ? [...c.marcacoes, "mkt:vip"].sort() : c.marcacoes;
}
