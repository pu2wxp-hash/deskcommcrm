/**
 * Regime `em_dia` (MP1 D8.6): o incremental de hora em hora.
 *
 *   - Pedidos por DATA DE ALTERAÇÃO (`dataAlteracaoInicial`/`dataAlteracaoFinal`,
 *     `AAAA-MM-DD HH:MM:SS` em Brasília), com 1 hora de sobreposição e janelas
 *     de até 1 ano. Pega situação nova, contato trocado e pedido novo de
 *     QUALQUER idade.
 *     ⚠️ Não medido no Bling real (sem conta de teste): se a troca de situação
 *     ou de contato não mexer na data de alteração, a releitura de 90 dias
 *     (`sumidos.ts`) é a fonte desses casos.
 *   - Contatos alterados (`criterio=1`), filtrados aos já conhecidos, são relidos.
 *   - Contatos novos de comprador são detalhados; compradores novos são
 *     materializados direto (os de loja pendente esperam).
 */
import { ErroDoBling } from "./cliente";
import { INTERVALO_DO_INCREMENTAL_MS, LIMITE_DA_PAGINA, SOBREPOSICAO_DO_INCREMENTAL_MS } from "./constantes";
import { detalharContato, fatias, vinculosSemDetalhe } from "./contatos";
import { cursor, dataHoraDoBling, gravarComGeracao, gravarCursor, somar, type ContextoDaFase } from "./estado";
import { paginaDePedidos } from "./leitura";
import { materializarPendentes, type DepsDaMaterializacao } from "./materializar";
import { gravarPedidos, lerLista } from "./pedidos";
import { fichasDosCompradores, recalcularFichas } from "./recalculo";
import { listagemDeContatosSchema } from "./tipos";

const UM_ANO_MS = 365 * 86_400_000;

interface CursorDoIncremental {
  /** Início da janela de alteração (ISO). */
  de: string;
  /** Fim da janela (ISO), fixado no início da passada. */
  ate: string;
  pagina: number;
  /** Etapa: pedidos, depois contatos alterados. */
  etapa: "pedidos" | "contatos";
  paginaDeContatos: number;
}

export function incrementalVencido(ctx: Pick<ContextoDaFase, "estado" | "agora">): boolean {
  const ultimo = ctx.estado.ultimo_incremental_em;
  return !ultimo || ctx.agora.getTime() - Date.parse(ultimo) >= INTERVALO_DO_INCREMENTAL_MS;
}

/** Uma chamada do incremental. `true` = passada concluída. */
export async function faseIncremental(
  ctx: ContextoDaFase,
  deps: DepsDaMaterializacao,
  /** Antes de importar: só atualiza a preparação, nada vai para o CRM (D8.3). */
  soPreparacao = false,
): Promise<boolean> {
  const afetados = new Set<string>();
  let c = cursor<CursorDoIncremental>(ctx, "incremental");
  if (!c || !c.ate) {
    const ultimo = ctx.estado.ultimo_incremental_em ?? ctx.estado.importado_em ?? ctx.agora.toISOString();
    let de = Date.parse(ultimo) - SOBREPOSICAO_DO_INCREMENTAL_MS;
    de = Math.max(de, ctx.agora.getTime() - UM_ANO_MS); // janela de até 1 ano
    c = { de: new Date(de).toISOString(), ate: ctx.agora.toISOString(), pagina: 1, etapa: "pedidos", paginaDeContatos: 1 };
    await gravarCursor(ctx, "incremental", c);
  }
  const filtro = { dataAlteracaoInicial: dataHoraDoBling(new Date(c.de)), dataAlteracaoFinal: dataHoraDoBling(new Date(c.ate)) };
  try {
    while (c.etapa === "pedidos") {
      if (!ctx.cli.podeChamar()) return false;
      const lista = await paginaDePedidos(ctx, filtro, c.pagina);
      const g = await gravarPedidos(ctx, lista);
      for (const x of g.afetados) afetados.add(x);
      c = lista.length >= LIMITE_DA_PAGINA ? { ...c, pagina: c.pagina + 1 } : { ...c, etapa: "contatos", paginaDeContatos: 1 };
      await gravarCursor(ctx, "incremental", c);
    }
    for (;;) {
      if (!ctx.cli.podeChamar()) return false;
      const l = lerLista(
        ctx,
        listagemDeContatosSchema,
        await ctx.cli.get("/contatos", { ...filtro, criterio: 1, pagina: c.paginaDeContatos, limite: LIMITE_DA_PAGINA }),
      );
      const ids = (l?.data ?? []).map((x) => x.id);
      for (const f of fatias(ids)) {
        const { data } = await ctx.db
          .from("bling_comprador_contatos")
          .select("bling_contato_id, comprador_id")
          .eq("organization_id", ctx.orgId)
          .eq("bling_empresa_id", ctx.empresaId)
          .in("bling_contato_id", f);
        for (const v of (data ?? []) as { bling_contato_id: number; comprador_id: string }[]) {
          await detalharContato(ctx, Number(v.bling_contato_id), v.comprador_id);
          afetados.add(v.comprador_id);
          somar(ctx, "contatos_alterados");
        }
      }
      if (ids.length < LIMITE_DA_PAGINA) break;
      c = { ...c, paginaDeContatos: c.paginaDeContatos + 1 };
      await gravarCursor(ctx, "incremental", c);
    }
    // Contatos novos de comprador ainda sem detalhe.
    for (const v of await vinculosSemDetalhe(ctx, 0, 500)) {
      if (!ctx.cli.podeChamar()) return false;
      await detalharContato(ctx, v.bling_contato_id, v.comprador_id);
      afetados.add(v.comprador_id);
    }
  } catch (e) {
    if (!(e instanceof ErroDoBling) || e.codigo !== "orcamento") throw e;
    return false;
  } finally {
    if (afetados.size > 0 && !soPreparacao) await recalcularFichas(ctx, await fichasDosCompradores(ctx, afetados));
  }
  // Compradores novos (e os liberados) vão direto para o CRM.
  if (!soPreparacao) await materializarPendentes(ctx, deps, "regime");
  await gravarComGeracao(ctx, { ultimo_incremental_em: c.ate, cursores: { ...ctx.estado.cursores, incremental: null } });
  return true;
}
