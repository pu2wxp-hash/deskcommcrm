/**
 * Os sumidos (MP1 D8.6), a cada 6 horas: relista os últimos 90 dias pela data
 * do pedido e confirma, um a um, os pedidos que a relistagem não trouxe.
 *
 *   - A passada é retomável entre chamadas (id da passada e cursor) e vale se
 *     terminar em até 2 horas; depois disso recomeça.
 *   - Só conta pedidos da CONTA CONECTADA (a conta antiga, congelada pela troca
 *     de conta, fica de fora) e com data dentro da janela desta passada.
 *   - Cada sumido é confirmado por `GET /pedidos/vendas/{id}`: 404 = excluído;
 *     200 = a linha é atualizada com o detalhe (a data ou a loja mudou).
 *   - Mais de 2% sumidos: nada é marcado e vai um aviso para a Central.
 */
import { randomUUID } from "node:crypto";

import { ErroDoBling } from "./cliente";
import {
  INTERVALO_DOS_SUMIDOS_MS,
  JANELA_DOS_SUMIDOS_DIAS,
  LIMIAR_DOS_SUMIDOS,
  LIMITE_DA_PAGINA,
  VALIDADE_DA_PASSADA_DOS_SUMIDOS_MS,
} from "./constantes";
import { lerTudo } from "./contatos";
import { cursor, gravarComGeracao, gravarCursor, somar, type ContextoDaFase } from "./estado";
import { paginaDePedidos, somarDias } from "./leitura";
import { gravarPedidos } from "./pedidos";
import { fichasDosCompradores, recalcularFichas } from "./recalculo";
import { detalheDoPedidoSchema, envelope } from "./tipos";

interface CursorDosSumidos {
  passada: string;
  iniciadaEm: string;
  de: string;
  ate: string;
  pagina: number;
  vistos: number[];
  /** Listagem acabou; agora confirmando. */
  confirmando: number[] | null;
}

export function sumidosVencidos(ctx: Pick<ContextoDaFase, "estado" | "agora">): boolean {
  const ultimo = ctx.estado.ultimos_sumidos_em;
  return !ultimo || ctx.agora.getTime() - Date.parse(ultimo) >= INTERVALO_DOS_SUMIDOS_MS;
}

/** Uma chamada da passada dos sumidos. `true` = passada concluída. */
export async function faseSumidos(ctx: ContextoDaFase): Promise<boolean> {
  let c = cursor<CursorDosSumidos>(ctx, "sumidos");
  if (!c || !c.passada || ctx.agora.getTime() - Date.parse(c.iniciadaEm) > VALIDADE_DA_PASSADA_DOS_SUMIDOS_MS) {
    c = {
      passada: randomUUID(),
      iniciadaEm: ctx.agora.toISOString(),
      de: somarDias(ctx.hoje, -JANELA_DOS_SUMIDOS_DIAS),
      ate: ctx.hoje,
      pagina: 1,
      vistos: [],
      confirmando: null,
    };
    await gravarCursor(ctx, "sumidos", c);
  }
  const afetados = new Set<string>();
  try {
    while (c.confirmando === null) {
      if (!ctx.cli.podeChamar()) return false;
      const lista = await paginaDePedidos(ctx, { dataInicial: c.de, dataFinal: c.ate }, c.pagina);
      const vistos: number[] = [...c.vistos, ...lista.map((p) => p.id)];
      if (lista.length >= LIMITE_DA_PAGINA) {
        c = { ...c, pagina: c.pagina + 1, vistos };
      } else {
        const visto = new Set(vistos);
        const { de, ate }: { de: string; ate: string } = c;
        const nossos: { id: number }[] = await lerTudo<{ id: number }>((a: number, b: number) =>
          ctx.db
            .from("bling_pedidos")
            .select("id")
            .eq("organization_id", ctx.orgId)
            .eq("bling_empresa_id", ctx.empresaId)
            .eq("excluido", false)
            .gte("data", de)
            .lte("data", ate)
            .order("id")
            .range(a, b),
        );
        const sumidos: number[] = nossos.map((p) => Number(p.id)).filter((id) => !visto.has(id));
        somar(ctx, "sumidos_candidatos", sumidos.length);
        if (nossos.length > 0 && sumidos.length / nossos.length > LIMIAR_DOS_SUMIDOS) {
          // Mais de 2%: provavelmente a listagem falhou, não o Bling apagou.
          ctx.avisos.push({ tipo: "sumidos", n: sumidos.length });
          somar(ctx, "sumidos_acima_do_limiar");
          await gravarComGeracao(ctx, { ultimos_sumidos_em: ctx.agora.toISOString(), cursores: { ...ctx.estado.cursores, sumidos: null } });
          return true;
        }
        c = { ...c, vistos: [], confirmando: sumidos };
      }
      await gravarCursor(ctx, "sumidos", c);
    }
    let fila: number[] = c.confirmando ?? [];
    while (fila.length > 0) {
      if (!ctx.cli.podeChamar()) return false;
      const id = fila[0]!;
      const corpo = await ctx.cli.get(`/pedidos/vendas/${id}`);
      if (corpo === null) {
        const { data } = await ctx.db
          .from("bling_pedidos")
          .update({ excluido: true, excluido_em: ctx.agora.toISOString(), updated_at: ctx.agora.toISOString() })
          .eq("organization_id", ctx.orgId)
          .eq("bling_empresa_id", ctx.empresaId)
          .eq("id", id)
          .select("comprador_id");
        for (const l of (data ?? []) as { comprador_id: string | null }[]) if (l.comprador_id) afetados.add(l.comprador_id);
        somar(ctx, "sumidos_excluidos");
      } else {
        const r = envelope(detalheDoPedidoSchema).safeParse(corpo);
        if (r.success) {
          const g = await gravarPedidos(ctx, [r.data.data]);
          for (const x of g.afetados) afetados.add(x);
          somar(ctx, "sumidos_atualizados");
        }
      }
      fila = fila.slice(1);
      c = { ...c, confirmando: fila };
      await gravarCursor(ctx, "sumidos", c);
    }
  } catch (e) {
    if (!(e instanceof ErroDoBling) || e.codigo !== "orcamento") throw e;
    return false;
  } finally {
    if (afetados.size > 0) await recalcularFichas(ctx, await fichasDosCompradores(ctx, afetados));
  }
  await gravarComGeracao(ctx, { ultimos_sumidos_em: ctx.agora.toISOString(), cursores: { ...ctx.estado.cursores, sumidos: null } });
  return true;
}
