/**
 * Gravação dos pedidos lidos do Bling em `bling_pedidos` e dos compradores em
 * `bling_compradores` (MP1 D4, D5, D6 e D10). Usado pela leitura (`lendo`),
 * pelo incremental, pelos sumidos e pela adoção de órfãos.
 *
 * O que NUNCA acontece aqui:
 *   - nenhuma escrita fora de `bling_*` (fichas, empresas e `orders` são da
 *     materialização e do recálculo);
 *   - pedido de contato do Bling marcado por anonimização, ou de documento que
 *     casa com uma marca, não é gravado (D10);
 *   - Consumidor Final é ignorado;
 *   - o CPF nunca é gravado em claro: vai cifrado por `encrypt_cpf` e, se a
 *     cifra falha, a fase inteira falha fechada (`ErroDaCifra`).
 */
import type { z } from "zod";

import { canalSugerido, ehMarketplace, type CanalDaLoja } from "./classificar";
import { ehConsumidorFinal } from "./dados-do-contato";
import { documentoDoComprador, type DocumentoDoComprador } from "./documento";
import { somar, type ContextoDaFase } from "./estado";
import { canalDeVendaSchema, envelope, type PedidoDaListagem } from "./tipos";

/** Sem a chave de cifra do CRM a integração não roda (D4). */
export class ErroDaCifra extends Error {
  constructor() {
    super("sem_cifra");
    this.name = "ErroDaCifra";
  }
}

/** Confere que `encrypt_cpf` funciona antes de qualquer fase. */
export async function cifraDisponivel(ctx: Pick<ContextoDaFase, "db">): Promise<boolean> {
  const { data, error } = await ctx.db.rpc("encrypt_cpf", { p_plaintext: "00000000000" });
  return !error && data != null;
}

async function cifrarCpf(ctx: Pick<ContextoDaFase, "db">, cpf: string): Promise<string> {
  const { data, error } = await ctx.db.rpc("encrypt_cpf", { p_plaintext: cpf });
  if (error || data == null) throw new ErroDaCifra();
  return data as string;
}

/** O canal de uma loja; loja desconhecida entra no mapa (sugerida antes de importar, pendente depois). */
export async function canalDaLoja(ctx: ContextoDaFase, lojaId: number): Promise<CanalDaLoja> {
  const chave = String(lojaId);
  const atual = ctx.estado.mapa_lojas?.[chave];
  if (atual) return atual;
  const canais = { ...(ctx.estado.cache?.canais ?? {}) };
  if (lojaId !== 0 && !canais[chave]) {
    const r = envelope(canalDeVendaSchema).safeParse(await ctx.cli.get(`/canais-venda/${lojaId}`));
    if (r.success) canais[chave] = { descricao: r.data.data.descricao ?? null, tipo: r.data.data.tipo ?? null, situacao: r.data.data.situacao ?? null };
  }
  const c = canais[chave];
  const sugerido = canalSugerido({
    lojaId,
    tipo: c?.tipo,
    descricao: c?.descricao,
    agrupador: c?.tipo ? ctx.estado.cache?.tipos?.[c.tipo] ?? null : null,
  });
  // Antes de importar, quem administra confere o mapa sugerido; depois, loja nova
  // espera a escolha (D6) — exceto a loja 0, que nasce Ignorar. Loja que o Bling
  // não descreve (canal apagado ou ilegível) também espera: chutar "Loja própria"
  // esconderia os compradores dela sem ninguém decidir.
  const desconhecida = lojaId !== 0 && !c;
  const canal: CanalDaLoja = lojaId !== 0 && (ctx.estado.importado_em || desconhecida) ? "pendente" : sugerido;
  const mapa_lojas = { ...(ctx.estado.mapa_lojas ?? {}), [chave]: canal };
  const cache = { ...(ctx.estado.cache ?? {}), canais };
  // Mapa e cache não dependem da geração: são fatos da conta, não trabalho da fase.
  const { error } = await ctx.db.from("bling_estado").update({ mapa_lojas, cache }).eq("organization_id", ctx.orgId);
  if (error) throw new Error(`bling_estado mapa: ${error.message}`);
  ctx.estado.mapa_lojas = mapa_lojas;
  ctx.estado.cache = cache;
  if (canal === "pendente") {
    somar(ctx, "lojas_pendentes");
    ctx.avisos.push({ tipo: "loja_pendente" });
  }
  return canal;
}

interface LinhaDoVinculo {
  bling_contato_id: number;
  comprador_id: string;
}

/** Os contatos do Bling marcados pela anonimização (o comprador ficou ignorado para sempre). */
async function contatosMarcados(ctx: ContextoDaFase, ids: number[]): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const { data } = await ctx.db
    .from("bling_comprador_contatos")
    .select("bling_contato_id, comprador_id")
    .eq("organization_id", ctx.orgId)
    .in("bling_contato_id", ids);
  const vinculos = (data ?? []) as LinhaDoVinculo[];
  if (vinculos.length === 0) return new Set();
  const { data: comps } = await ctx.db
    .from("bling_compradores")
    .select("id")
    .eq("organization_id", ctx.orgId)
    .eq("ignorado_para_sempre", true)
    .in("id", [...new Set(vinculos.map((v) => v.comprador_id))]);
  const marcados = new Set(((comps ?? []) as { id: string }[]).map((c) => c.id));
  return new Set(vinculos.filter((v) => marcados.has(v.comprador_id)).map((v) => v.bling_contato_id));
}

async function documentoMarcado(ctx: ContextoDaFase, doc: DocumentoDoComprador): Promise<boolean> {
  if (doc.tipo !== "cpf" && doc.tipo !== "cnpj") return false;
  const { data, error } = await ctx.db.rpc("fn_bling_documento_marcado", { p_org: ctx.orgId, p_doc_hash: doc.docHash });
  if (error) throw new Error(`fn_bling_documento_marcado: ${error.message}`);
  return data === true;
}

/**
 * O comprador do documento nesta conta (cria se não existe) e o vínculo do
 * contato do Bling com ele. Se o contato estava ligado a outro comprador (ganhou
 * documento, ou trocou de documento), o vínculo e os pedidos dele migram, e o
 * comprador antigo entra em `migrados` para o recálculo da ficha dele.
 */
export async function garantirComprador(
  ctx: ContextoDaFase,
  doc: DocumentoDoComprador,
  contato: { id: number; nome: string | null },
  migrados: Set<string>,
): Promise<string> {
  const base = { organization_id: ctx.orgId, bling_empresa_id: ctx.empresaId, doc_hash: doc.docHash };
  let id: string | null = null;
  const achar = async () => {
    const { data } = await ctx.db
      .from("bling_compradores")
      .select("id")
      .eq("organization_id", ctx.orgId)
      .eq("bling_empresa_id", ctx.empresaId)
      .eq("doc_hash", doc.docHash)
      .maybeSingle();
    return (data as { id: string } | null)?.id ?? null;
  };
  id = await achar();
  if (!id) {
    const linha: Record<string, unknown> = {
      ...base,
      doc_tipo: doc.tipo,
      tipo_pessoa: doc.pessoa,
      nome: contato.nome,
      cnpj: doc.cnpj,
    };
    if (doc.cpf) {
      linha.cpf_hash = doc.cpfHash;
      linha.cpf_cifrado = await cifrarCpf(ctx, doc.cpf);
    }
    const { error } = await ctx.db.from("bling_compradores").insert(linha);
    if (error && error.code !== "23505") throw new Error(`bling_compradores: ${error.message}`);
    id = await achar();
    if (!id) throw new Error("bling_compradores: comprador não apareceu depois do insert");
    somar(ctx, "compradores_novos");
  }

  const { data: vinc } = await ctx.db
    .from("bling_comprador_contatos")
    .select("comprador_id")
    .eq("organization_id", ctx.orgId)
    .eq("bling_empresa_id", ctx.empresaId)
    .eq("bling_contato_id", contato.id)
    .maybeSingle();
  const anterior = (vinc as { comprador_id: string } | null)?.comprador_id ?? null;
  if (anterior === null) {
    const { error } = await ctx.db.from("bling_comprador_contatos").insert({
      organization_id: ctx.orgId,
      bling_empresa_id: ctx.empresaId,
      bling_contato_id: contato.id,
      comprador_id: id,
    });
    if (error && error.code !== "23505") throw new Error(`bling_comprador_contatos: ${error.message}`);
  } else if (anterior !== id) {
    await ctx.db
      .from("bling_comprador_contatos")
      .update({ comprador_id: id })
      .eq("organization_id", ctx.orgId)
      .eq("bling_empresa_id", ctx.empresaId)
      .eq("bling_contato_id", contato.id);
    await ctx.db
      .from("bling_pedidos")
      .update({ comprador_id: id, doc_hash: doc.docHash })
      .eq("organization_id", ctx.orgId)
      .eq("bling_empresa_id", ctx.empresaId)
      .eq("bling_contato_id", contato.id);
    // O detalhe do contato vai junto: a próxima leitura do contato regrava.
    migrados.add(anterior);
    somar(ctx, "compradores_migrados");
  }
  return id;
}

export interface ResultadoDaGravacao {
  /** Compradores cujos pedidos mudaram (a ficha deles é recalculada). */
  afetados: Set<string>;
  gravados: number;
  pulados: number;
}

/** Linha de pedido para `bling_pedidos`, a partir da listagem ou do detalhe. */
function linhaDoPedido(p: PedidoDaListagem, ctx: ContextoDaFase): Record<string, unknown> {
  return {
    organization_id: ctx.orgId,
    bling_empresa_id: ctx.empresaId,
    id: p.id,
    numero: p.numero == null ? null : String(p.numero),
    numero_loja: p.numeroLoja == null ? null : String(p.numeroLoja),
    data: p.data.slice(0, 10),
    total: Number(p.total ?? 0),
    total_produtos: p.totalProdutos == null ? null : Number(p.totalProdutos),
    situacao_id: p.situacao?.id ?? null,
    situacao_valor: p.situacao?.valor ?? null,
    loja_id: p.loja?.id ?? 0,
    bling_contato_id: p.contato?.id ?? null,
    contato_nome: p.contato?.nome ?? null,
    contato_tipo: p.contato?.tipoPessoa ?? null,
    visto_em: ctx.agora.toISOString(),
    excluido: false,
    excluido_em: null,
    updated_at: ctx.agora.toISOString(),
  };
}

/**
 * Grava uma página de pedidos. Pedidos de loja que não é marketplace (nem
 * pendente) ficam sem comprador e sem `doc_hash` — não guardamos documento de
 * quem não é comprador dos marketplaces (D6, critério 240).
 */
export async function gravarPedidos(ctx: ContextoDaFase, pedidos: readonly PedidoDaListagem[]): Promise<ResultadoDaGravacao> {
  const r: ResultadoDaGravacao = { afetados: new Set(), gravados: 0, pulados: 0 };
  if (pedidos.length === 0) return r;
  const ids = pedidos.map((p) => p.id);
  const { data: existentes } = await ctx.db
    .from("bling_pedidos")
    .select("id, comprador_id")
    .eq("organization_id", ctx.orgId)
    .eq("bling_empresa_id", ctx.empresaId)
    .in("id", ids);
  const antes = new Map(((existentes ?? []) as { id: number; comprador_id: string | null }[]).map((e) => [Number(e.id), e.comprador_id]));
  const marcados = await contatosMarcados(ctx, pedidos.map((p) => p.contato?.id).filter((x): x is number => typeof x === "number"));
  const consumidorFinal = ctx.estado.cache?.consumidor_final ?? null;
  const migrados = new Set<string>();

  for (const p of pedidos) {
    const contato = p.contato ?? null;
    if (contato && ehConsumidorFinal({ id: contato.id, nome: contato.nome }, consumidorFinal)) {
      r.pulados += 1;
      somar(ctx, "consumidor_final");
      continue;
    }
    if (contato && marcados.has(contato.id)) {
      r.pulados += 1;
      somar(ctx, "pulados_por_anonimizacao");
      continue;
    }
    const linha = linhaDoPedido(p, ctx);
    const canal = await canalDaLoja(ctx, Number(linha.loja_id));
    let compradorId: string | null = null;
    if (contato && (ehMarketplace(canal) || canal === "pendente")) {
      const doc = documentoDoComprador({ numeroDocumento: contato.numeroDocumento, tipoPessoa: contato.tipoPessoa, contatoId: contato.id });
      if (await documentoMarcado(ctx, doc)) {
        r.pulados += 1;
        somar(ctx, "pulados_por_anonimizacao");
        continue;
      }
      compradorId = await garantirComprador(ctx, doc, { id: contato.id, nome: contato.nome ?? null }, migrados);
      linha.doc_hash = doc.docHash;
    } else {
      linha.doc_hash = null;
    }
    linha.comprador_id = compradorId;
    const { error } = await ctx.db.from("bling_pedidos").upsert(linha, { onConflict: "organization_id,bling_empresa_id,id" });
    if (error) throw new Error(`bling_pedidos: ${error.message}`);
    r.gravados += 1;
    const anterior = antes.get(p.id) ?? null;
    if (compradorId) r.afetados.add(compradorId);
    // Pedido que muda de contato muda de comprador: as duas fichas recalculam (D7).
    if (anterior && anterior !== compradorId) r.afetados.add(anterior);
  }
  for (const m of migrados) r.afetados.add(m);
  somar(ctx, "pedidos_gravados", r.gravados);
  return r;
}

/** Lê uma lista `{ data: [...] }` com Zod; resposta inválida vira lista vazia contada. */
export function lerLista<T extends z.ZodTypeAny>(ctx: Pick<ContextoDaFase, "contagens">, schema: T, corpo: unknown): z.infer<T> | null {
  const r = schema.safeParse(corpo);
  if (!r.success) {
    somar(ctx, "respostas_invalidas");
    return null;
  }
  return r.data;
}
