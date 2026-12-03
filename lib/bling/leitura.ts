/**
 * Fase `lendo` (MP1 D8.1): a listagem inteira dos pedidos, para trás, em
 * janelas de um mês, mais os dados da conta (canais, tipos de canal, situações
 * e Consumidor Final).
 *
 *   - Cada janela termina na véspera do início da anterior. A primeira termina hoje.
 *   - Ao fim de cada janela, uma segunda passada compara o CONJUNTO de ids. Se
 *     divergir (exclusão ou inclusão no meio da paginação), a janela é relida
 *     dia a dia, a UNIÃO fica, e a divergência é contada.
 *   - A leitura para depois de 24 meses seguidos vazios e passa a
 *     `detalhando_contatos`.
 *   - Tudo retomável: o cursor é gravado a cada página, com a geração.
 */
import { ErroDoBling } from "./cliente";
import { LIMITE_DA_PAGINA, MESES_VAZIOS_PARA_PARAR } from "./constantes";
import { cursor, gravarComGeracao, gravarCursor, somar, type CacheDoBling, type ContextoDaFase } from "./estado";
import { gravarPedidos, lerLista, type ResultadoDaGravacao } from "./pedidos";
import {
  canalDeVendaSchema,
  envelope,
  listagemDeCanaisSchema,
  listagemDePedidosSchema,
  modulosSchema,
  situacoesDoModuloSchema,
  tiposDeCanalSchema,
} from "./tipos";
import { z } from "zod";

export interface CursorDaLeitura {
  /** Último dia (inclusivo) da janela atual. */
  fim: string;
  pagina: number;
  /** Ids vistos na 1ª passada desta janela. */
  ids: number[];
  /** Passada de conferência. */
  conferindo: boolean;
  confPagina: number;
  confIds: number[];
  /** Releitura dia a dia depois de divergência. */
  diaria: { dia: string; pagina: number } | null;
  vazios: number;
}

/** AAAA-MM-DD ± dias. */
export function somarDias(dia: string, n: number): string {
  const d = new Date(`${dia}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Primeiro dia da janela de um mês que termina em `fim`. */
export function inicioDaJanela(fim: string): string {
  const d = new Date(`${fim}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return somarDias(d.toISOString().slice(0, 10), 1);
}

const consumidorFinalSchema = envelope(z.object({ id: z.coerce.number().int() }));

/** Canais, tipos, situações e Consumidor Final — lidos uma vez por carga. */
export async function lerDadosDaConta(ctx: ContextoDaFase, forcar = false): Promise<void> {
  const cache: CacheDoBling = { ...(ctx.estado.cache ?? {}) };
  let mudou = false;
  if (forcar || !cache.tipos) {
    const t = lerLista(ctx, tiposDeCanalSchema, await ctx.cli.get("/canais-venda/tipos"));
    cache.tipos = Object.fromEntries((t?.data ?? []).map((x) => [x.tipo, x.agrupador ?? null]));
    mudou = true;
  }
  if (forcar || !cache.canais) {
    const canais: NonNullable<CacheDoBling["canais"]> = {};
    for (let pagina = 1; pagina <= 20; pagina++) {
      const l = lerLista(ctx, listagemDeCanaisSchema, await ctx.cli.get("/canais-venda", { pagina, limite: LIMITE_DA_PAGINA }));
      for (const c of l?.data ?? []) canais[String(c.id)] = { descricao: c.descricao ?? null, tipo: c.tipo ?? null, situacao: c.situacao ?? null };
      if (!l || l.data.length < LIMITE_DA_PAGINA) break;
    }
    cache.canais = canais;
    mudou = true;
  }
  if (forcar || !cache.situacoes) {
    const m = lerLista(ctx, modulosSchema, await ctx.cli.get("/situacoes/modulos"));
    const vendas = (m?.data ?? []).find((x) => (x.nome ?? "").toLowerCase().includes("venda"));
    if (vendas) {
      const s = lerLista(ctx, situacoesDoModuloSchema, await ctx.cli.get(`/situacoes/modulos/${vendas.id}`));
      cache.situacoes = (s?.data ?? []).map((x) => ({ id: x.id, nome: x.nome, idHerdado: x.idHerdado ?? null }));
    } else {
      cache.situacoes = [];
    }
    mudou = true;
  }
  if (forcar || cache.consumidor_final === undefined) {
    const r = consumidorFinalSchema.safeParse(await ctx.cli.get("/contatos/consumidor-final"));
    cache.consumidor_final = r.success ? r.data.data.id : null;
    mudou = true;
  }
  if (mudou) await gravarComGeracao(ctx, { cache });
}

/** Lê uma página da listagem de pedidos. */
export async function paginaDePedidos(
  ctx: ContextoDaFase,
  filtro: Record<string, string>,
  pagina: number,
): Promise<z.infer<typeof listagemDePedidosSchema>["data"]> {
  const l = lerLista(ctx, listagemDePedidosSchema, await ctx.cli.get("/pedidos/vendas", { ...filtro, pagina, limite: LIMITE_DA_PAGINA }));
  somar(ctx, "paginas_lidas");
  return l?.data ?? [];
}

function juntar(a: Set<string>, r: ResultadoDaGravacao): void {
  for (const x of r.afetados) a.add(x);
}

/**
 * Uma chamada da fase `lendo`. Devolve `true` quando a leitura acabou (e a
 * fase passou a `detalhando_contatos`).
 */
export async function faseLendo(ctx: ContextoDaFase): Promise<boolean> {
  await lerDadosDaConta(ctx);
  let c: CursorDaLeitura = cursor<CursorDaLeitura>(ctx, "leitura") ?? {
    fim: ctx.hoje,
    pagina: 1,
    ids: [],
    conferindo: false,
    confPagina: 1,
    confIds: [],
    diaria: null,
    vazios: 0,
  };
  const afetados = new Set<string>();
  try {
    for (;;) {
      if (c.vazios >= MESES_VAZIOS_PARA_PARAR) {
        await gravarComGeracao(ctx, { fase: "detalhando_contatos", cursores: { ...ctx.estado.cursores, leitura: c } });
        return true;
      }
      if (!ctx.cli.podeChamar()) break;
      const inicio = inicioDaJanela(c.fim);
      const janela = { dataInicial: inicio, dataFinal: c.fim };

      if (c.diaria) {
        // Releitura dia a dia da janela divergente: a união dos dias fica.
        const lista = await paginaDePedidos(ctx, { dataInicial: c.diaria.dia, dataFinal: c.diaria.dia }, c.diaria.pagina);
        juntar(afetados, await gravarPedidos(ctx, lista));
        if (lista.length >= LIMITE_DA_PAGINA) c = { ...c, diaria: { dia: c.diaria.dia, pagina: c.diaria.pagina + 1 } };
        else if (c.diaria.dia >= c.fim) c = proximaJanela(c, true);
        else c = { ...c, diaria: { dia: somarDias(c.diaria.dia, 1), pagina: 1 } };
      } else if (!c.conferindo) {
        const lista = await paginaDePedidos(ctx, janela, c.pagina);
        juntar(afetados, await gravarPedidos(ctx, lista));
        const ids = [...c.ids, ...lista.map((p) => p.id)];
        c = lista.length >= LIMITE_DA_PAGINA ? { ...c, pagina: c.pagina + 1, ids } : { ...c, ids, conferindo: true, confPagina: 1, confIds: [] };
      } else {
        // Conferência: só os ids. Divergiu → releitura diária.
        const lista = await paginaDePedidos(ctx, janela, c.confPagina);
        const confIds = [...c.confIds, ...lista.map((p) => p.id)];
        if (lista.length >= LIMITE_DA_PAGINA) {
          c = { ...c, confPagina: c.confPagina + 1, confIds };
        } else {
          const a = new Set(c.ids);
          const b = new Set(confIds);
          const igual = a.size === b.size && [...a].every((x) => b.has(x));
          if (igual) {
            c = proximaJanela(c, a.size > 0);
          } else {
            somar(ctx, "janelas_divergentes");
            c = { ...c, conferindo: false, diaria: { dia: inicio, pagina: 1 } };
          }
        }
      }
      await gravarCursor(ctx, "leitura", c);
    }
  } catch (e) {
    if (!(e instanceof ErroDoBling) || e.codigo !== "orcamento") throw e;
  } finally {
    if (afetados.size > 0) somar(ctx, "compradores_tocados", afetados.size);
  }
  return false;
}

function proximaJanela(c: CursorDaLeitura, teveAlgo: boolean): CursorDaLeitura {
  return {
    fim: somarDias(inicioDaJanela(c.fim), -1),
    pagina: 1,
    ids: [],
    conferindo: false,
    confPagina: 1,
    confIds: [],
    diaria: null,
    vazios: teveAlgo ? 0 : c.vazios + 1,
  };
}

// Reexportado para o detalhe de canal desconhecido.
export const canalUnicoSchema = envelope(canalDeVendaSchema);
