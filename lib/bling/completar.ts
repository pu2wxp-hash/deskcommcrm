/**
 * Fase `completando` (MP1 D8.5): detalhe dos pedidos de compradores com ficha
 * (itens, frete, desconto, CNPJ do intermediador só para conferência) e depois
 * dos produtos (categoria → família). Recalcula quem mudou.
 *
 * Variação de produto (medido na documentação, MP1 §3): `GET /produtos/{id}`
 * de uma variação traz `categoria` própria e `variacao.produtoPai.id`. Vale a
 * da variação; se vier vazia (id 0 ou ausente), a do pai; senão `sem-categoria`.
 *
 * Também adota órfãos: pedido de loja que virou marketplace depois (mudança de
 * mapa) não tem comprador — o detalhe do pedido traz o contato com documento, e
 * ele ganha comprador aqui, sem que a leitura guarde documento de quem não é
 * comprador dos marketplaces.
 */
import { ehMarketplace } from "./classificar";
import { ErroDoBling } from "./cliente";
import { gravarComGeracao, somar, type ContextoDaFase } from "./estado";
import { gravarPedidos } from "./pedidos";
import { fichasDosCompradores, recalcularFichas } from "./recalculo";
import { categoriasSchema, detalheDoPedidoSchema, envelope, produtoSchema } from "./tipos";
import { LIMITE_DA_PAGINA } from "./constantes";

const LOTE = 50;

/** A categoria de um produto, com a regra da variação. 0 = sem categoria. */
export async function categoriaDoProduto(ctx: ContextoDaFase, produtoId: number): Promise<number> {
  const cache = ctx.estado.cache?.produtos ?? {};
  if (cache[String(produtoId)] !== undefined) return cache[String(produtoId)]!;
  const r = envelope(produtoSchema).safeParse(await ctx.cli.get(`/produtos/${produtoId}`));
  let cat = 0;
  if (r.success) {
    cat = r.data.data.categoria?.id ?? 0;
    const pai = r.data.data.variacao?.produtoPai?.id ?? null;
    if (!cat && pai) {
      const rp = envelope(produtoSchema).safeParse(await ctx.cli.get(`/produtos/${pai}`));
      if (rp.success) cat = rp.data.data.categoria?.id ?? 0;
      somar(ctx, "variacoes_pelo_pai");
    }
  }
  ctx.estado.cache = { ...(ctx.estado.cache ?? {}), produtos: { ...cache, [String(produtoId)]: cat } };
  return cat;
}

async function lerCategorias(ctx: ContextoDaFase): Promise<void> {
  if (ctx.estado.cache?.categorias) return;
  const categorias: Record<string, string> = {};
  for (let pagina = 1; pagina <= 20; pagina++) {
    const r = categoriasSchema.safeParse(await ctx.cli.get("/categorias/produtos", { pagina, limite: LIMITE_DA_PAGINA }));
    for (const c of r.success ? r.data.data : []) categorias[String(c.id)] = c.descricao ?? "";
    if (!r.success || r.data.data.length < LIMITE_DA_PAGINA) break;
  }
  ctx.estado.cache = { ...(ctx.estado.cache ?? {}), categorias };
}

/** Pedidos de loja de marketplace sem comprador: o detalhe traz o contato. */
async function adotarOrfaos(ctx: ContextoDaFase, afetados: Set<string>): Promise<void> {
  const lojas = Object.entries(ctx.estado.mapa_lojas ?? {})
    .filter(([, c]) => ehMarketplace(c))
    .map(([id]) => Number(id));
  if (lojas.length === 0) return;
  const { data } = await ctx.db
    .from("bling_pedidos")
    .select("id")
    .eq("organization_id", ctx.orgId)
    .eq("bling_empresa_id", ctx.empresaId)
    .is("comprador_id", null)
    .eq("excluido", false)
    .in("loja_id", lojas)
    .limit(LOTE);
  for (const p of (data ?? []) as { id: number }[]) {
    if (!ctx.cli.podeChamar()) return;
    const r = envelope(detalheDoPedidoSchema).safeParse(await ctx.cli.get(`/pedidos/vendas/${p.id}`));
    if (!r.success) continue;
    const g = await gravarPedidos(ctx, [r.data.data]);
    for (const x of g.afetados) afetados.add(x);
    somar(ctx, "orfaos_adotados");
  }
}

/** Uma chamada de `completando`. `true` = terminou e passou a `em_dia`. */
export async function faseCompletando(ctx: ContextoDaFase): Promise<boolean> {
  const afetados = new Set<string>();
  try {
    await lerCategorias(ctx);
    await adotarOrfaos(ctx, afetados);
    for (;;) {
      if (!ctx.cli.podeChamar()) break;
      const { data, error } = await ctx.db
        .from("bling_pedidos")
        .select("id, comprador_id")
        .eq("organization_id", ctx.orgId)
        .eq("bling_empresa_id", ctx.empresaId)
        .is("detalhado_em", null)
        .eq("excluido", false)
        .not("comprador_id", "is", null)
        .order("id")
        .limit(LOTE);
      if (error) throw new Error(`bling_pedidos: ${error.message}`);
      const lote = (data ?? []) as { id: number; comprador_id: string }[];
      if (lote.length === 0) {
        await gravarComGeracao(ctx, { fase: "em_dia", cache: ctx.estado.cache });
        await recalcularFichas(ctx, await fichasDosCompradores(ctx, afetados));
        return true;
      }
      for (const p of lote) {
        if (!ctx.cli.podeChamar()) break;
        const corpo = await ctx.cli.get(`/pedidos/vendas/${p.id}`);
        const r = corpo === null ? null : envelope(detalheDoPedidoSchema).safeParse(corpo);
        if (r === null) {
          // 404: o pedido sumiu do Bling — é dos "sumidos", não daqui.
          await ctx.db
            .from("bling_pedidos")
            .update({ detalhado_em: ctx.agora.toISOString() })
            .eq("organization_id", ctx.orgId)
            .eq("bling_empresa_id", ctx.empresaId)
            .eq("id", p.id);
          continue;
        }
        if (!r.success) {
          somar(ctx, "respostas_invalidas");
          continue;
        }
        const d = r.data.data;
        const itens = [];
        for (const i of d.itens ?? []) {
          const produtoId = i.produto?.id ?? null;
          if (produtoId) await categoriaDoProduto(ctx, produtoId);
          itens.push({ produto_id: produtoId, descricao: i.descricao ?? null, quantidade: i.quantidade ?? null, valor: i.valor ?? null });
        }
        const detalhe = {
          itens,
          frete: d.transporte?.frete ?? null,
          desconto: d.desconto?.valor ?? null,
          intermediador_cnpj: d.intermediador?.cnpj || null,
        };
        await ctx.db
          .from("bling_pedidos")
          .update({ detalhe, detalhado_em: ctx.agora.toISOString() })
          .eq("organization_id", ctx.orgId)
          .eq("bling_empresa_id", ctx.empresaId)
          .eq("id", p.id);
        afetados.add(p.comprador_id);
        somar(ctx, "pedidos_detalhados");
      }
      await gravarComGeracao(ctx, { cache: ctx.estado.cache });
    }
  } catch (e) {
    if (!(e instanceof ErroDoBling) || e.codigo !== "orcamento") throw e;
    await gravarComGeracao(ctx, { cache: ctx.estado.cache });
  }
  if (afetados.size > 0) await recalcularFichas(ctx, await fichasDosCompradores(ctx, afetados));
  return false;
}
