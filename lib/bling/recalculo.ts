/**
 * Recálculo por ficha (MP1 D7) e a projeção em `orders` (D5).
 *
 * A classificação é POR FICHA: soma os compradores ligados a ela (MEI PF + PJ,
 * dois compradores mesclados). Grava só o que mudou:
 *   - marcações `mkt:` por `fn_bling_regravar_marcacoes` (só quando o conjunto muda);
 *   - campos "(Bling)" por `fn_contato_anotar_campos` (só quando algum valor muda);
 *   - `orders` refeito a partir de `bling_pedidos` (fonte única), sem tocar em
 *     pedido anonimizado.
 *
 * Também mora aqui:
 *   - a "compra nova" (D3): pedido que passa a contar pela 1ª vez
 *     (`bling_pedidos.contou_em`) vira UMA atividade `bling_compra_nova` em cada
 *     negócio do funil MktPlaces do contato, deduplicada por
 *     `metadata.bling_pedido_id`. Nunca move, fecha nem reabre negócio;
 *   - o apagado (D10): ficha apagada por uma pessoa → comprador ignorado e os
 *     `orders` órfãos apagados;
 *   - o mesclado (D10): segue `is_merged_into`.
 */
import { TIPO_BLING_COMPRA_NOVA } from "@/lib/leads/activity-vocabulary";

import {
  CHAVES_DOS_CAMPOS,
  centavos,
  classificarFicha,
  familiaPadrao,
  fichasVip,
  horaDoPedido,
  marcacoesComVip,
  pedidoConta,
  ROTULO_DO_MARKETPLACE,
  statusDoPedido,
  ehMarketplace,
  type ConfigDaClassificacao,
  type FichaParaClassificar,
  type PedidoParaClassificar,
} from "./classificar";
import { COLUNAS_DO_COMPRADOR, COLUNAS_DO_PEDIDO, fatias, lerTudo, uf, type LinhaDePedido, type LinhaDoComprador } from "./contatos";
import { configDaClassificacao, cursor, gravarComGeracao, gravarCursor, somar, type ContextoDaFase, type EstadoDoBling } from "./estado";

interface LinhaDaFicha {
  id: string;
  phone_number: string | null;
  email: string | null;
  tags: string[] | null;
  custom_fields: Record<string, unknown> | null;
  is_merged_into: string | null;
  is_anonymized: boolean;
}

/** Família de um produto: o mapa editável, senão o nome normalizado da categoria. */
export function familiaDoProduto(e: Pick<EstadoDoBling, "cache" | "familias">, produtoId: number | null | undefined): string | null {
  if (produtoId == null) return null;
  const cat = e.cache?.produtos?.[String(produtoId)];
  if (cat === undefined) return null;
  if (!cat) return "sem-categoria";
  const mapa = e.familias?.[String(cat)];
  if (mapa) return familiaPadrao(mapa);
  return familiaPadrao(e.cache?.categorias?.[String(cat)] ?? null);
}

function paraClassificar(p: LinhaDePedido, c: LinhaDoComprador, e: EstadoDoBling): PedidoParaClassificar {
  const itens = p.detalhe?.itens ?? [];
  return {
    id: Number(p.id),
    data: p.data,
    total: Number(p.total),
    situacaoId: p.situacao_id,
    lojaId: Number(p.loja_id),
    excluido: p.excluido,
    contatoNome: c.dados?.por_contato?.[String(p.bling_contato_id)]?.nome ?? p.contato_nome,
    uf: uf(c.dados ?? {}, p.bling_contato_id),
    produtos: itens.map((i) => (i.descricao ?? "").trim()).filter((x) => x !== ""),
    familias: itens.map((i) => familiaDoProduto(e, i.produto_id)).filter((x): x is string => x !== null),
  };
}

/** Os dados de contato do pedido mais recente (apelido e e-mail de repasse). */
function dadosDoMaisRecente(compradores: { c: LinhaDoComprador; pedidos: LinhaDePedido[] }[]) {
  let ref: { p: LinhaDePedido; c: LinhaDoComprador } | null = null;
  for (const { c, pedidos } of compradores)
    for (const p of pedidos) if (!ref || p.data > ref.p.data || (p.data === ref.p.data && Number(p.id) > Number(ref.p.id))) ref = { p, c };
  if (!ref) return null;
  return ref.c.dados?.por_contato?.[String(ref.p.bling_contato_id)] ?? null;
}

/** Valor igual para fins de "mudou?" (números e listas). */
function igual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

export interface OpcoesDoRecalculo {
  /** Conjunto VIP do recálculo completo; sem ele, vale o corte guardado. */
  vip?: Set<string>;
}

/** Segue `is_merged_into` até a ficha viva. */
async function fichaViva(ctx: ContextoDaFase, id: string): Promise<string | null> {
  let atual: string | null = id;
  for (let i = 0; i < 6 && atual; i++) {
    const { data } = await ctx.db.from("contacts").select("id, is_merged_into").eq("organization_id", ctx.orgId).eq("id", atual).maybeSingle();
    const linha = data as { id: string; is_merged_into: string | null } | null;
    if (!linha) return null;
    if (!linha.is_merged_into) return linha.id;
    atual = linha.is_merged_into;
  }
  return null;
}

/** As fichas dos compradores dados (para recalcular depois de uma escrita em `bling_pedidos`). */
export async function fichasDosCompradores(ctx: ContextoDaFase, compradorIds: Iterable<string>): Promise<string[]> {
  const ids = [...new Set(compradorIds)];
  const out = new Set<string>();
  for (const f of fatias(ids)) {
    const { data } = await ctx.db.from("bling_compradores").select("contact_id").eq("organization_id", ctx.orgId).in("id", f);
    for (const l of (data ?? []) as { contact_id: string | null }[]) if (l.contact_id) out.add(l.contact_id);
  }
  return [...out];
}

/** Recalcula as fichas dadas: marcações, campos, `orders` e compra nova. */
export async function recalcularFichas(ctx: ContextoDaFase, contactIds: Iterable<string>, opcoes: OpcoesDoRecalculo = {}): Promise<void> {
  const cfg = configDaClassificacao(ctx.estado, ctx.hoje);
  const ids = [...new Set(contactIds)];
  for (const lote of fatias(ids, 100)) {
    // Mesclado: o comprador passa para a ficha viva.
    const { data: brutas } = await ctx.db
      .from("contacts")
      .select("id, phone_number, email, tags, custom_fields, is_merged_into, is_anonymized")
      .eq("organization_id", ctx.orgId)
      .in("id", lote);
    const fichas = new Map(((brutas ?? []) as LinhaDaFicha[]).map((f) => [f.id, f]));
    const alvo = new Set<string>();
    for (const id of lote) {
      const f = fichas.get(id);
      if (!f) continue;
      if (f.is_merged_into) {
        const viva = await fichaViva(ctx, f.is_merged_into);
        await ctx.db.from("bling_compradores").update({ contact_id: viva }).eq("organization_id", ctx.orgId).eq("contact_id", id);
        if (viva) {
          alvo.add(viva);
          if (!fichas.has(viva)) {
            const { data } = await ctx.db
              .from("contacts")
              .select("id, phone_number, email, tags, custom_fields, is_merged_into, is_anonymized")
              .eq("organization_id", ctx.orgId)
              .eq("id", viva)
              .maybeSingle();
            if (data) fichas.set(viva, data as LinhaDaFicha);
          }
        }
        somar(ctx, "fichas_mescladas_seguidas");
      } else {
        alvo.add(id);
      }
    }
    const alvos = [...alvo].filter((id) => !fichas.get(id)?.is_anonymized);
    if (alvos.length === 0) continue;

    const { data: cs } = await ctx.db
      .from("bling_compradores")
      .select(COLUNAS_DO_COMPRADOR)
      .eq("organization_id", ctx.orgId)
      .eq("ignorado", false)
      .in("contact_id", alvos);
    const compradores = (cs ?? []) as LinhaDoComprador[];
    const pedidos: LinhaDePedido[] = [];
    for (const f of fatias(compradores.map((c) => c.id))) {
      const lidos = await lerTudo<LinhaDePedido>((de, ate) =>
        ctx.db.from("bling_pedidos").select(COLUNAS_DO_PEDIDO).eq("organization_id", ctx.orgId).in("comprador_id", f).order("id").range(de, ate),
      );
      pedidos.push(...lidos);
    }
    const porComprador = new Map<string, LinhaDePedido[]>();
    for (const p of pedidos) porComprador.set(p.comprador_id!, [...(porComprador.get(p.comprador_id!) ?? []), p]);

    for (const contactId of alvos) {
      const ficha = fichas.get(contactId)!;
      const meus = compradores.filter((c) => c.contact_id === contactId).map((c) => ({ c, pedidos: porComprador.get(c.id) ?? [] }));
      await recalcularUma(ctx, cfg, ficha, meus, opcoes);
    }
  }
}

async function recalcularUma(
  ctx: ContextoDaFase,
  cfg: ConfigDaClassificacao,
  ficha: LinhaDaFicha,
  meus: { c: LinhaDoComprador; pedidos: LinhaDePedido[] }[],
  opcoes: OpcoesDoRecalculo,
): Promise<void> {
  const ref = dadosDoMaisRecente(meus);
  const entrada: FichaParaClassificar = {
    compradores: meus.map(({ c, pedidos }) => ({
      docTipo: c.doc_tipo as never,
      pessoa: c.tipo_pessoa,
      pedidos: pedidos.map((p) => paraClassificar(p, c, ctx.estado)),
    })),
    temContato: Boolean(ficha.phone_number || ficha.email),
    apelido: ref?.apelido ?? null,
    emailRepasse: ref?.emailRepasse ?? null,
  };
  const k = classificarFicha(entrada, cfg);
  const corte = ctx.estado.cache?.vip;
  const vip = opcoes.vip
    ? opcoes.vip.has(ficha.id)
    : Boolean(corte?.ativo && k.conta && k.documentoValido && k.gasto >= corte.corte);
  const novas = marcacoesComVip(k, vip);

  const atuaisMkt = (ficha.tags ?? []).filter((t) => t === "mkt" || t.startsWith("mkt:")).sort();
  if (!igual(atuaisMkt, [...novas].sort())) {
    const { data, error } = await ctx.db.rpc("fn_bling_regravar_marcacoes", { p_org: ctx.orgId, p_contato: ficha.id, p_novas: novas });
    if (error) throw new Error(`fn_bling_regravar_marcacoes: ${error.message}`);
    if (data === true) {
      somar(ctx, "marcacoes_regravadas");
      ctx.efeito = true;
    }
  }

  const cf = ficha.custom_fields ?? {};
  if (k.campos === null) {
    const remover = CHAVES_DOS_CAMPOS.filter((ch) => ch in cf);
    if (remover.length > 0) await anotar(ctx, ficha.id, {}, remover);
  } else {
    const campos = k.campos as unknown as Record<string, unknown>;
    const mudou = Object.entries(campos).some(([ch, v]) => !igual(cf[ch], v));
    const remover = CHAVES_DOS_CAMPOS.filter((ch) => !(ch in campos) && ch in cf);
    if (mudou || remover.length > 0) await anotar(ctx, ficha.id, campos, remover);
  }

  await projetarPedidos(ctx, cfg, ficha.id, meus);
  await comprasNovas(ctx, cfg, ficha.id, meus);
}

async function anotar(ctx: ContextoDaFase, contato: string, campos: Record<string, unknown>, remover: string[]): Promise<void> {
  const { error } = await ctx.db.rpc("fn_contato_anotar_campos", { p_org: ctx.orgId, p_contato: contato, p_campos: campos, p_remover: remover });
  if (error) throw new Error(`fn_contato_anotar_campos: ${error.message}`);
  somar(ctx, "campos_gravados");
  ctx.efeito = true;
}

export function externalIdDoPedido(empresa: string, id: number): string {
  return `bling:${empresa}:${id}`;
}

/** Refaz a projeção em `orders` dos pedidos desta ficha (fonte única: `bling_pedidos`). */
async function projetarPedidos(
  ctx: ContextoDaFase,
  cfg: ConfigDaClassificacao,
  contactId: string,
  meus: { c: LinhaDoComprador; pedidos: LinhaDePedido[] }[],
): Promise<void> {
  const linhas: Record<string, unknown>[] = [];
  for (const { c, pedidos } of meus) {
    for (const p of pedidos) {
      const canal = cfg.mapaLojas[String(p.loja_id)];
      if (!ehMarketplace(canal)) continue; // pendente, loja própria e ignorar não vão à tela
      const situacao = cfg.situacoes.find((s) => s.id === p.situacao_id);
      linhas.push({
        organization_id: ctx.orgId,
        external_provider: "external",
        external_id: externalIdDoPedido(p.bling_empresa_id, Number(p.id)),
        contact_id: contactId,
        ordered_at: horaDoPedido(p.data),
        total_cents: centavos(Number(p.total)),
        currency: "BRL",
        status: statusDoPedido({ situacaoId: p.situacao_id, excluido: p.excluido }, cfg),
        updated_at_remote: null,
        payload: {
          platform: "bling",
          data: p.data,
          numero: p.numero ?? null,
          numero_loja: p.numero_loja ?? null,
          loja_id: Number(p.loja_id),
          canal: ROTULO_DO_MARKETPLACE[canal],
          conta: cfg.nomesDasLojas?.[String(p.loja_id)] ?? null,
          bling_empresa_id: c.bling_empresa_id,
          situacao: situacao?.nome ?? null,
          situacao_id: p.situacao_id,
          itens: (p.detalhe?.itens ?? []).map((i) => ({ descricao: i.descricao ?? null })),
          frete: (p.detalhe as { frete?: number } | null)?.frete ?? null,
        },
      });
    }
  }
  if (linhas.length === 0) return;
  for (const f of fatias(linhas, 200)) {
    const { data: anon } = await ctx.db
      .from("orders")
      .select("external_id, contact_id, status, total_cents, payload")
      .eq("organization_id", ctx.orgId)
      .eq("external_provider", "external")
      .in("external_id", f.map((l) => l.external_id as string));
    const existentes = new Map(
      ((anon ?? []) as { external_id: string; is_anonymized?: boolean; contact_id: string | null; status: string; total_cents: number; payload: unknown }[]).map((o) => [o.external_id, o]),
    );
    const { data: anonimizados } = await ctx.db
      .from("orders")
      .select("external_id")
      .eq("organization_id", ctx.orgId)
      .eq("external_provider", "external")
      .eq("is_anonymized", true)
      .in("external_id", f.map((l) => l.external_id as string));
    const travados = new Set(((anonimizados ?? []) as { external_id: string }[]).map((o) => o.external_id));
    const gravar = f.filter((l) => {
      if (travados.has(l.external_id as string)) return false;
      const e = existentes.get(l.external_id as string);
      return !e || e.contact_id !== l.contact_id || e.status !== l.status || e.total_cents !== l.total_cents || !igual(e.payload, l.payload);
    });
    if (gravar.length === 0) continue;
    const { error } = await ctx.db.from("orders").upsert(gravar, { onConflict: "organization_id,external_provider,external_id" });
    if (error) throw new Error(`orders: ${error.message}`);
    somar(ctx, "pedidos_projetados", gravar.length);
    ctx.efeito = true;
  }
}

/** Pedidos que passam a contar pela 1ª vez: `contou_em` e a atividade no negócio do MktPlaces. */
async function comprasNovas(
  ctx: ContextoDaFase,
  cfg: ConfigDaClassificacao,
  contactId: string,
  meus: { c: LinhaDoComprador; pedidos: LinhaDePedido[] }[],
): Promise<void> {
  const novos: { p: LinhaDePedido; c: LinhaDoComprador }[] = [];
  for (const { c, pedidos } of meus)
    for (const p of pedidos) if (!p.contou_em && pedidoConta(paraClassificar(p, c, ctx.estado), cfg)) novos.push({ p, c });
  if (novos.length === 0) return;
  for (const f of fatias(novos)) {
    for (const { p } of f) {
      await ctx.db
        .from("bling_pedidos")
        .update({ contou_em: ctx.agora.toISOString() })
        .eq("organization_id", ctx.orgId)
        .eq("bling_empresa_id", p.bling_empresa_id)
        .eq("id", p.id);
      p.contou_em = ctx.agora.toISOString();
    }
  }
  // Só depois da importação, e só para quem tem negócio no MktPlaces.
  if (!ctx.estado.importado_em || !ctx.estado.pipeline_id) return;
  const { data: leads } = await ctx.db
    .from("crm_leads")
    .select("id")
    .eq("organization_id", ctx.orgId)
    .eq("pipeline_id", ctx.estado.pipeline_id)
    .eq("contact_id", contactId);
  const negocios = (leads ?? []) as { id: string }[];
  if (negocios.length === 0) return;
  for (const { p } of novos) {
    const canal = cfg.mapaLojas[String(p.loja_id)];
    const rotulo = ehMarketplace(canal) ? ROTULO_DO_MARKETPLACE[canal] : "marketplace";
    const [, mes, dia] = p.data.split("-");
    const valor = Number(p.total).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
    for (const n of negocios) {
      const { data: ja } = await ctx.db
        .from("crm_lead_activities")
        .select("id")
        .eq("organization_id", ctx.orgId)
        .eq("lead_id", n.id)
        .eq("type", TIPO_BLING_COMPRA_NOVA)
        .contains("metadata", { bling_pedido_id: String(p.id) })
        .limit(1);
      if (((ja ?? []) as unknown[]).length > 0) continue;
      const { error } = await ctx.db.from("crm_lead_activities").insert({
        organization_id: ctx.orgId,
        lead_id: n.id,
        contact_id: contactId,
        type: TIPO_BLING_COMPRA_NOVA,
        source_module: "bling",
        actor_kind: "system",
        payload: { texto: `Comprou de novo em ${dia}/${mes} no ${rotulo} — ${valor}` },
        metadata: { bling_pedido_id: String(p.id), bling_empresa_id: p.bling_empresa_id },
      });
      if (error) throw new Error(`crm_lead_activities: ${error.message}`);
      somar(ctx, "compras_novas");
      ctx.efeito = true;
    }
  }
}

/** D10: ficha apagada por uma pessoa → comprador ignorado e `orders` órfãos apagados. */
export async function varrerApagados(ctx: ContextoDaFase): Promise<void> {
  const { data } = await ctx.db
    .from("bling_compradores")
    .select("id, bling_empresa_id")
    .eq("organization_id", ctx.orgId)
    .eq("ignorado", false)
    .is("contact_id", null)
    .not("materializado_em", "is", null)
    .limit(500);
  const apagados = (data ?? []) as { id: string; bling_empresa_id: string }[];
  for (const c of apagados) {
    await ctx.db
      .from("bling_compradores")
      .update({ ignorado: true, ignorado_motivo: "apagado_por_uma_pessoa", ignorado_em: ctx.agora.toISOString() })
      .eq("organization_id", ctx.orgId)
      .eq("id", c.id);
    const pedidos = await lerTudo<{ id: number; bling_empresa_id: string }>((de, ate) =>
      ctx.db.from("bling_pedidos").select("id, bling_empresa_id").eq("organization_id", ctx.orgId).eq("comprador_id", c.id).order("id").range(de, ate),
    );
    for (const f of fatias(pedidos.map((p) => externalIdDoPedido(p.bling_empresa_id, Number(p.id))))) {
      await ctx.db
        .from("orders")
        .delete()
        .eq("organization_id", ctx.orgId)
        .eq("external_provider", "external")
        .is("contact_id", null)
        .eq("is_anonymized", false)
        .in("external_id", f);
    }
    somar(ctx, "compradores_apagados");
    ctx.efeito = true;
  }
}

// ── Recálculo diário (03h America/Sao_Paulo), em lotes, com cursor ─────────

interface CursorDoRecalculo {
  dia: string;
  depoisDe: string;
  vip: string[];
  corte: number;
  ativo: boolean;
}

const LOTE_DO_RECALCULO = 300;

/** Uma chamada do recálculo diário. `true` = terminou. */
export async function faseRecalculo(ctx: ContextoDaFase): Promise<boolean> {
  await varrerApagados(ctx);
  let c = cursor<CursorDoRecalculo>(ctx, "recalculo");
  if (!c || c.dia !== ctx.hoje) {
    // 1º passo: gasto por ficha de todos os compradores, para o VIP.
    const cfg = configDaClassificacao(ctx.estado, ctx.hoje);
    const compradores = await lerTudo<LinhaDoComprador>((de, ate) =>
      ctx.db.from("bling_compradores").select(COLUNAS_DO_COMPRADOR).eq("organization_id", ctx.orgId).eq("ignorado", false).not("contact_id", "is", null).order("id").range(de, ate),
    );
    const pedidos = await lerTudo<LinhaDePedido>((de, ate) =>
      ctx.db.from("bling_pedidos").select(COLUNAS_DO_PEDIDO).eq("organization_id", ctx.orgId).not("comprador_id", "is", null).order("id").range(de, ate),
    );
    const porComprador = new Map<string, LinhaDePedido[]>();
    for (const p of pedidos) porComprador.set(p.comprador_id!, [...(porComprador.get(p.comprador_id!) ?? []), p]);
    const porFicha = new Map<string, FichaParaClassificar>();
    for (const comp of compradores) {
      const f = porFicha.get(comp.contact_id!) ?? { compradores: [], temContato: false };
      porFicha.set(comp.contact_id!, {
        ...f,
        compradores: [
          ...f.compradores,
          { docTipo: comp.doc_tipo as never, pessoa: comp.tipo_pessoa, pedidos: (porComprador.get(comp.id) ?? []).map((p) => paraClassificar(p, comp, ctx.estado)) },
        ],
      });
    }
    const resumo = [...porFicha.entries()].map(([id, f]) => {
      const k = classificarFicha(f, cfg);
      return { id, gasto: k.gasto, documentoValido: k.documentoValido, conta: k.conta };
    });
    const vip = fichasVip(resumo);
    const corte = vip.size > 0 ? Math.min(...resumo.filter((r) => vip.has(r.id)).map((r) => r.gasto)) : 0;
    c = { dia: ctx.hoje, depoisDe: "", vip: [...vip], corte, ativo: vip.size > 0 };
    await gravarCursor(ctx, "recalculo", c);
    const cache = { ...(ctx.estado.cache ?? {}), vip: { ativo: c.ativo, corte: c.corte } };
    await gravarComGeracao(ctx, { cache });
  }
  const vip = new Set(c.vip);
  for (;;) {
    if (!ctx.cli.noPrazo()) return false;
    let q = ctx.db
      .from("bling_compradores")
      .select("contact_id")
      .eq("organization_id", ctx.orgId)
      .not("contact_id", "is", null)
      .order("contact_id")
      .limit(LOTE_DO_RECALCULO);
    if (c.depoisDe) q = q.gt("contact_id", c.depoisDe);
    const { data } = await q;
    const ids = [...new Set(((data ?? []) as { contact_id: string }[]).map((x) => x.contact_id))];
    if (ids.length === 0) break;
    await recalcularFichas(ctx, ids, { vip });
    c = { ...c, depoisDe: ids[ids.length - 1]! };
    await gravarCursor(ctx, "recalculo", c);
  }
  // O cursor sai junto: com ele no estado, `recalculoVencido` acharia o recálculo
  // "em curso" o dia inteiro e o incremental e os sumidos nunca rodariam.
  await gravarComGeracao(ctx, {
    ultimo_recalculo_dia: ctx.hoje,
    recalcular_tudo: false,
    cursores: { ...(ctx.estado.cursores ?? {}), recalculo: null },
  });
  return true;
}
