/**
 * Fase `detalhando_contatos` (MP1 D8.2) e o ensaio (D8.3).
 *
 * O detalhe de cada contato de comprador (`GET /contatos/{id}`) vira
 * `bling_compradores.dados.por_contato[<id>]` — telefone, e-mail real, e-mail
 * de repasse, apelido, endereço e UF já normalizados por `dadosParaAFicha`.
 * Nada vai para o CRM aqui: o ensaio só CONTA (critério 230).
 */
import { classificarFicha, fichasVip, ROTULO_DO_MARKETPLACE, type FichaParaClassificar } from "./classificar";
import { ErroDoBling } from "./cliente";
import { dadosParaAFicha, type DadosParaAFicha } from "./dados-do-contato";
import { documentoValido } from "./documento";
import { configDaClassificacao, cursor, gravarComGeracao, gravarCursor, somar, type ContextoDaFase } from "./estado";
import { detalheDoContatoSchema, envelope } from "./tipos";

const LOTE = 200;

export interface DadosDoComprador {
  por_contato?: Record<string, (DadosParaAFicha & { lido_em: string }) | null>;
}

export interface LinhaDoComprador {
  id: string;
  bling_empresa_id: string;
  doc_tipo: string;
  doc_hash: string;
  cpf_hash: string | null;
  cpf_cifrado: string | null;
  cnpj: string | null;
  tipo_pessoa: "F" | "J" | "E" | null;
  nome: string | null;
  dados: DadosDoComprador;
  contact_id: string | null;
  company_id: string | null;
  materializado_em: string | null;
  ignorado: boolean;
  ignorado_para_sempre: boolean;
  congelado: boolean;
}

export const COLUNAS_DO_COMPRADOR =
  "id, bling_empresa_id, doc_tipo, doc_hash, cpf_hash, cpf_cifrado, cnpj, tipo_pessoa, nome, dados, contact_id, company_id, materializado_em, ignorado, ignorado_para_sempre, congelado";

/** Lê e guarda o detalhe de UM contato do Bling no comprador dele. */
export async function detalharContato(ctx: ContextoDaFase, contatoId: number, compradorId: string): Promise<void> {
  const corpo = await ctx.cli.get(`/contatos/${contatoId}`);
  const r = corpo === null ? null : envelope(detalheDoContatoSchema).safeParse(corpo);
  const dados = r && r.success ? { ...dadosParaAFicha(r.data.data), lido_em: ctx.agora.toISOString() } : null;
  if (r && !r.success) somar(ctx, "respostas_invalidas");
  const { data } = await ctx.db.from("bling_compradores").select("dados").eq("organization_id", ctx.orgId).eq("id", compradorId).maybeSingle();
  const atual = ((data as { dados: DadosDoComprador } | null)?.dados ?? {}) as DadosDoComprador;
  const por_contato = { ...(atual.por_contato ?? {}), [String(contatoId)]: dados };
  await ctx.db
    .from("bling_compradores")
    .update({ dados: { ...atual, por_contato }, detalhado_em: ctx.agora.toISOString(), updated_at: ctx.agora.toISOString() })
    .eq("organization_id", ctx.orgId)
    .eq("id", compradorId);
  somar(ctx, "contatos_detalhados");
}

/** Os vínculos contato → comprador ainda sem detalhe, a partir de um cursor. */
export async function vinculosSemDetalhe(
  ctx: ContextoDaFase,
  depoisDe: number,
  limite = LOTE,
): Promise<{ bling_contato_id: number; comprador_id: string }[]> {
  const { data, error } = await ctx.db
    .from("bling_comprador_contatos")
    .select("bling_contato_id, comprador_id")
    .eq("organization_id", ctx.orgId)
    .eq("bling_empresa_id", ctx.empresaId)
    .gt("bling_contato_id", depoisDe)
    .order("bling_contato_id", { ascending: true })
    .limit(limite);
  if (error) throw new Error(`bling_comprador_contatos: ${error.message}`);
  const vinculos = (data ?? []) as { bling_contato_id: number; comprador_id: string }[];
  if (vinculos.length === 0) return [];
  const { data: comps } = await ctx.db
    .from("bling_compradores")
    .select("id, dados, ignorado_para_sempre")
    .eq("organization_id", ctx.orgId)
    .in("id", [...new Set(vinculos.map((v) => v.comprador_id))]);
  const porId = new Map(((comps ?? []) as { id: string; dados: DadosDoComprador; ignorado_para_sempre: boolean }[]).map((c) => [c.id, c]));
  return vinculos.filter((v) => {
    const c = porId.get(v.comprador_id);
    if (!c || c.ignorado_para_sempre) return false;
    return !Object.prototype.hasOwnProperty.call(c.dados?.por_contato ?? {}, String(v.bling_contato_id));
  });
}

/** Uma chamada de `detalhando_contatos`. `true` = terminou (ensaio pronto). */
export async function faseDetalhandoContatos(ctx: ContextoDaFase): Promise<boolean> {
  let depoisDe = cursor<number>(ctx, "contatos") ?? 0;
  try {
    for (;;) {
      if (!ctx.cli.podeChamar()) return false;
      const { data, error } = await ctx.db
        .from("bling_comprador_contatos")
        .select("bling_contato_id")
        .eq("organization_id", ctx.orgId)
        .eq("bling_empresa_id", ctx.empresaId)
        .gt("bling_contato_id", depoisDe)
        .order("bling_contato_id", { ascending: true })
        .limit(LOTE);
      if (error) throw new Error(`bling_comprador_contatos: ${error.message}`);
      const fatia = (data ?? []) as { bling_contato_id: number }[];
      if (fatia.length === 0) break;
      const pendentes = await vinculosSemDetalhe(ctx, depoisDe, LOTE);
      const pendentesNaFatia = new Map(pendentes.map((p) => [p.bling_contato_id, p.comprador_id]));
      for (const v of fatia) {
        const comprador = pendentesNaFatia.get(Number(v.bling_contato_id));
        if (comprador) await detalharContato(ctx, Number(v.bling_contato_id), comprador);
        depoisDe = Number(v.bling_contato_id);
        await gravarCursor(ctx, "contatos", depoisDe);
      }
    }
  } catch (e) {
    if (!(e instanceof ErroDoBling) || e.codigo !== "orcamento") throw e;
    return false;
  }
  const ensaio = await calcularEnsaio(ctx);
  await gravarComGeracao(ctx, {
    fase: ctx.estado.importado_em ? "materializando" : "aguardando_importar",
    ensaio,
    ensaio_desde: ctx.estado.importado_em ? ctx.estado.ensaio_desde : ctx.agora.toISOString(),
  });
  return true;
}

// ── Ensaio ────────────────────────────────────────────────────────────────

export interface LinhaDePedido {
  id: number;
  bling_empresa_id: string;
  numero: string | null;
  numero_loja: string | null;
  data: string;
  total: number;
  situacao_id: number | null;
  loja_id: number;
  bling_contato_id: number | null;
  contato_nome: string | null;
  comprador_id: string | null;
  excluido: boolean;
  detalhe: { itens?: { produto_id?: number | null; descricao?: string | null }[] } | null;
  contou_em: string | null;
}

export const COLUNAS_DO_PEDIDO =
  "id, bling_empresa_id, numero, numero_loja, data, total, situacao_id, loja_id, bling_contato_id, contato_nome, comprador_id, excluido, detalhe, contou_em";

/** Lê todas as linhas de uma consulta paginada (PostgREST devolve até 1000 por vez). */
export async function lerTudo<T>(
  consulta: (de: number, ate: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
  passo = 1000,
): Promise<T[]> {
  const out: T[] = [];
  for (let de = 0; ; de += passo) {
    const { data, error } = await consulta(de, de + passo - 1);
    if (error) throw new Error(error.message);
    const lista = (data ?? []) as T[];
    out.push(...lista);
    if (lista.length < passo) return out;
  }
}

/** Fatias de até `n`. */
export function fatias<T>(lista: readonly T[], n = 200): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < lista.length; i += n) out.push(lista.slice(i, i + n));
  return out;
}

export function uf(dados: DadosDoComprador, contatoId: number | null): string | null {
  if (contatoId == null) return null;
  return dados.por_contato?.[String(contatoId)]?.uf ?? null;
}

/** As contagens do ensaio (D8.3). Só leitura: nenhuma linha fora de `bling_*`. */
export async function calcularEnsaio(ctx: ContextoDaFase): Promise<Record<string, unknown>> {
  const cfg = configDaClassificacao(ctx.estado, ctx.hoje);
  const compradores = await lerTudo<LinhaDoComprador>((de, ate) =>
    ctx.db
      .from("bling_compradores")
      .select(COLUNAS_DO_COMPRADOR)
      .eq("organization_id", ctx.orgId)
      .eq("bling_empresa_id", ctx.empresaId)
      .eq("ignorado", false)
      .order("id")
      .range(de, ate),
  );
  const pedidos = await lerTudo<LinhaDePedido>((de, ate) =>
    ctx.db
      .from("bling_pedidos")
      .select(COLUNAS_DO_PEDIDO)
      .eq("organization_id", ctx.orgId)
      .eq("bling_empresa_id", ctx.empresaId)
      .not("comprador_id", "is", null)
      .order("id")
      .range(de, ate),
  );
  const porComprador = new Map<string, LinhaDePedido[]>();
  for (const p of pedidos) porComprador.set(p.comprador_id!, [...(porComprador.get(p.comprador_id!) ?? []), p]);

  const contagem = {
    compradores: 0,
    pf: 0,
    pj: 0,
    por_canal: {} as Record<string, number>,
    unicos: 0,
    recorrentes: 0,
    vip: 0,
    sem_documento: 0,
    so_pedidos_que_nao_contam: 0,
    ja_no_crm: { cpf: 0, cnpj: 0, telefone: 0, email: 0 },
    conflitos_previstos: 0,
    lojas_pendentes: Object.entries(ctx.estado.mapa_lojas ?? {})
      .filter(([, c]) => c === "pendente")
      .map(([id]) => id),
    situacoes: (cfg.situacoes ?? []).map((s) => ({ id: s.id, nome: s.nome })),
  };
  const classif: { id: string; gasto: number; documentoValido: boolean; conta: boolean }[] = [];
  const telefones = new Map<string, string | null>();
  const emails = new Map<string, string | null>();
  for (const c of compradores) {
    const lista = porComprador.get(c.id) ?? [];
    const ficha: FichaParaClassificar = {
      compradores: [
        {
          docTipo: c.doc_tipo as never,
          pessoa: c.tipo_pessoa,
          pedidos: lista.map((p) => ({
            id: Number(p.id),
            data: p.data,
            total: Number(p.total),
            situacaoId: p.situacao_id,
            lojaId: Number(p.loja_id),
            excluido: p.excluido,
            contatoNome: p.contato_nome,
          })),
        },
      ],
      temContato: false,
    };
    const k = classificarFicha(ficha, cfg);
    contagem.compradores += 1;
    if (!k.conta) {
      contagem.so_pedidos_que_nao_contam += 1;
      continue;
    }
    if (c.tipo_pessoa === "J") contagem.pj += 1;
    else contagem.pf += 1;
    for (const canal of k.canais) {
      const rotulo = ROTULO_DO_MARKETPLACE[canal];
      contagem.por_canal[rotulo] = (contagem.por_canal[rotulo] ?? 0) + 1;
    }
    if (!documentoValido(c.doc_tipo as never)) contagem.sem_documento += 1;
    else if (k.compras >= 2) contagem.recorrentes += 1;
    else contagem.unicos += 1;
    classif.push({ id: c.id, gasto: k.gasto, documentoValido: k.documentoValido, conta: k.conta });
    for (const d of Object.values(c.dados?.por_contato ?? {})) {
      if (d?.celular) telefones.set(d.celular, c.cpf_hash);
      if (d?.emailReal) emails.set(d.emailReal, c.cpf_hash);
    }
  }
  contagem.vip = fichasVip(classif).size;

  const comCpf = compradores.map((c) => c.cpf_hash).filter((x): x is string => !!x);
  for (const f of fatias(comCpf)) {
    const { count } = await ctx.db.from("contacts").select("id", { count: "exact", head: true }).eq("organization_id", ctx.orgId).in("cpf_hash", f);
    contagem.ja_no_crm.cpf += count ?? 0;
  }
  const cnpjs = compradores.map((c) => c.cnpj).filter((x): x is string => !!x);
  for (const f of fatias(cnpjs)) {
    const { count } = await ctx.db.from("companies").select("id", { count: "exact", head: true }).eq("organization_id", ctx.orgId).in("normalized_cnpj", f);
    contagem.ja_no_crm.cnpj += count ?? 0;
  }
  for (const f of fatias([...telefones.keys()])) {
    const { data } = await ctx.db
      .from("contacts")
      .select("phone_number, cpf_hash")
      .eq("organization_id", ctx.orgId)
      .is("is_merged_into", null)
      .in("phone_number", f);
    for (const linha of (data ?? []) as { phone_number: string; cpf_hash: string | null }[]) {
      contagem.ja_no_crm.telefone += 1;
      const meu = telefones.get(linha.phone_number) ?? null;
      if (linha.cpf_hash && meu && linha.cpf_hash !== meu) contagem.conflitos_previstos += 1;
    }
  }
  for (const f of fatias([...emails.keys()])) {
    const { data } = await ctx.db
      .from("contacts")
      .select("email, cpf_hash")
      .eq("organization_id", ctx.orgId)
      .is("is_merged_into", null)
      .in("email", f);
    for (const linha of (data ?? []) as { email: string; cpf_hash: string | null }[]) {
      contagem.ja_no_crm.email += 1;
      const meu = emails.get(linha.email) ?? null;
      if (linha.cpf_hash && meu && linha.cpf_hash !== meu) contagem.conflitos_previstos += 1;
    }
  }
  return { ...contagem, calculado_em: ctx.agora.toISOString() };
}
