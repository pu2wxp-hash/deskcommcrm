/**
 * O motor de uma organização (MP1, D8 e D12): uma execução do cron.
 *
 *   1. Conexão conectada? Senão, só a fila do "Levar ao funil" anda (e o aviso
 *      de "precisa reconectar").
 *   2. Aluguel da fase (`executando_ate` = prazo + 30 s); outra execução
 *      rodando = pula.
 *   3. A cifra do CPF responde? Senão, falha FECHADO: nenhuma fase lê do Bling
 *      (gravaria comprador sem CPF cifrado).
 *   4. Uma fase por chamada, pela prioridade:
 *        lendo → detalhando_contatos → aguardando_importar (só o incremental
 *        de preparação) → materializando → (completando | em_dia), e nestas
 *        duas: recálculo diário às 03h (ou `recalcular_tudo`) > incremental de
 *        hora em hora > sumidos de 6 em 6 horas > completar.
 *   5. Erros do Bling: 429 diário bloqueia o dia e testa 1 chamada por hora;
 *      "precisa reconectar" vira aviso; 3 falhas seguidas viram aviso; o teto
 *      diário atingido 3 dias seguidos vira aviso.
 *   6. Uso do dia, `bling_execucoes` (sem dado pessoal), solta o aluguel.
 *   7. A fila do "Levar ao funil" (até 50 negócios por chamada).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

import { avisar, mensagemDoErro, resolverAvisos } from "./avisos";
import { ClienteDoBling, type DepsDoBling, ErroDoBling, lerConexao } from "./cliente";
import { DIAS_NO_TETO_PARA_AVISO, ENSAIO_PARADO_DIAS, FALHAS_PARA_AVISO, HORA_DO_RECALCULO } from "./constantes";
import { faseCompletando } from "./completar";
import { faseDetalhandoContatos } from "./contatos";
import {
  type ContextoDaFase,
  type EstadoDoBling,
  GeracaoMudou,
  garantirEstado,
  hojeEmSaoPaulo,
  horaEmSaoPaulo,
  soltarAluguel,
  tomarAluguel,
} from "./estado";
import { faseIncremental, incrementalVencido } from "./incremental";
import { faseLendo } from "./leitura";
import { processarFilaDoFunil } from "./levar-ao-funil";
import { criarEmpresasQueFaltam, type DepsDaMaterializacao, faseMaterializando } from "./materializar";
import { cifraDisponivel, ErroDaCifra } from "./pedidos";
import { faseRecalculo } from "./recalculo";
import { faseSumidos, sumidosVencidos } from "./sumidos";

export interface DepsDoMotor extends DepsDoBling {
  materializacao: DepsDaMaterializacao;
}

export interface ResultadoDaExecucao {
  orgId: string;
  /** O que rodou: uma fase, `pulado:<motivo>` ou `fila_do_funil`. */
  fase: string;
  efeito: boolean;
  chamadas: number;
  contagens: Record<string, number>;
  erro: string | null;
  negociosCriados: number;
}

const DIA_MS = 86_400_000;

/** O recálculo diário está devido? Às 03h de Brasília, uma vez por dia, ou quando pedido. */
export function recalculoVencido(e: EstadoDoBling, agora: Date): boolean {
  if (e.recalcular_tudo) return true;
  const hoje = hojeEmSaoPaulo(agora);
  const emCurso = (e.cursores as Record<string, { dia?: string } | null> | null)?.recalculo;
  if (emCurso && emCurso.dia === hoje) return true;
  return horaEmSaoPaulo(agora) >= HORA_DO_RECALCULO && e.ultimo_recalculo_dia !== hoje;
}

type Escolha = { nome: string; rodar: (ctx: ContextoDaFase) => Promise<boolean> };

/** A fase desta chamada (pura sobre o estado; a execução é do chamador). */
export function escolherFase(e: EstadoDoBling, agora: Date, deps: DepsDoMotor): Escolha | null {
  const ctxVencido = { estado: e, agora };
  switch (e.fase) {
    case "lendo":
      return { nome: "lendo", rodar: faseLendo };
    case "detalhando_contatos":
      return { nome: "detalhando_contatos", rodar: faseDetalhandoContatos };
    case "aguardando_importar":
      // Antes de importar, só a preparação (D8.3): nada vai para o CRM.
      return incrementalVencido(ctxVencido) ? { nome: "incremental_de_preparacao", rodar: (ctx) => faseIncremental(ctx, deps.materializacao, true) } : null;
    case "materializando":
      return { nome: "materializando", rodar: (ctx) => faseMaterializando(ctx, deps.materializacao) };
    case "completando":
    case "em_dia":
      if (recalculoVencido(e, agora))
        return {
          nome: "recalculo",
          // Módulo de empresas ligado depois da importação (D4, 241): o recálculo cria as empresas dos PJ.
          rodar: async (ctx) => {
            await criarEmpresasQueFaltam(ctx, deps.materializacao);
            return faseRecalculo(ctx);
          },
        };
      if (incrementalVencido(ctxVencido)) return { nome: "incremental", rodar: (ctx) => faseIncremental(ctx, deps.materializacao) };
      if (sumidosVencidos(ctxVencido)) return { nome: "sumidos", rodar: faseSumidos };
      if (e.fase === "completando") return { nome: "completando", rodar: faseCompletando };
      return null;
    default:
      return null;
  }
}

/** Uso do dia: zera na virada e conta dias seguidos no teto. */
function usoDoDia(e: EstadoDoBling, hoje: string): { uso: number; diasNoTeto: number } {
  if (e.uso_dia === hoje) return { uso: Number(e.uso_chamadas ?? 0), diasNoTeto: Number(e.dias_no_teto ?? 0) };
  const bateuOTeto = Number(e.uso_chamadas ?? 0) >= Number(e.teto_diario ?? 0);
  return { uso: 0, diasNoTeto: bateuOTeto ? Number(e.dias_no_teto ?? 0) + 1 : 0 };
}

async function registrar(db: SupabaseClient, r: ResultadoDaExecucao, iniciado: Date, terminado: Date): Promise<void> {
  const { error } = await db.from("bling_execucoes").insert({
    organization_id: r.orgId,
    fase: r.fase,
    iniciado_em: iniciado.toISOString(),
    terminado_em: terminado.toISOString(),
    chamadas: r.chamadas,
    contagens: r.contagens,
    efeito: r.efeito,
    erro: r.erro,
  });
  if (error) logger.warn("bling.execucao_nao_registrada", { organizationId: r.orgId, error: error.message });
}

async function filaDoFunil(db: SupabaseClient, orgId: string, r: ResultadoDaExecucao): Promise<void> {
  try {
    const f = await processarFilaDoFunil(db, orgId);
    r.negociosCriados = f.criados;
    if (f.criados > 0) {
      r.efeito = true;
      r.contagens.negocios_criados = (r.contagens.negocios_criados ?? 0) + f.criados;
    }
  } catch (e) {
    logger.error("bling.fila_do_funil_falhou", { organizationId: orgId, error: mensagemDoErro(e) });
  }
}

/** Uma execução para uma organização, dentro de `prazo`. Nunca lança. */
export async function executarOrganizacao(deps: DepsDoMotor, orgId: string, prazo: Date): Promise<ResultadoDaExecucao> {
  const { db } = deps;
  const relogio = deps.agora ?? (() => new Date());
  const iniciado = relogio();
  const r: ResultadoDaExecucao = { orgId, fase: "pulado:sem_conexao", efeito: false, chamadas: 0, contagens: {}, erro: null, negociosCriados: 0 };

  const conexao = await lerConexao(db, orgId).catch(() => null);
  if (!conexao || conexao.estado !== "conectada") {
    if (conexao?.estado === "precisa_reconectar") {
      await avisar(db, orgId, { tipo: "reconectar" });
      r.fase = "pulado:precisa_reconectar";
    }
    await filaDoFunil(db, orgId, r);
    if (r.efeito) r.fase = "fila_do_funil";
    return r;
  }

  await garantirEstado(db, orgId);
  const estado = await tomarAluguel(db, orgId, prazo, iniciado);
  if (!estado) {
    r.fase = "pulado:outra_execucao";
    return r;
  }
  const hoje = hojeEmSaoPaulo(iniciado);
  const { uso, diasNoTeto } = usoDoDia(estado, hoje);
  const patch: Record<string, unknown> = { uso_dia: hoje, dias_no_teto: diasNoTeto, ultima_execucao_em: iniciado.toISOString() };

  const cli = new ClienteDoBling(deps, orgId, {
    prazo,
    usoDoDia: uso,
    tetoDiario: Number(estado.teto_diario),
    bloqueadoDesde: estado.bloqueado_dia_desde,
    proximoTesteEm: estado.proximo_teste_em,
  });
  const ctx: ContextoDaFase = {
    db,
    cli,
    orgId,
    empresaId: conexao.bling_empresa_id ?? "",
    estado,
    agora: iniciado,
    hoje,
    contagens: r.contagens,
    efeito: false,
    avisos: [],
  };

  let falhou = false;
  try {
    if (!(await cifraDisponivel(ctx))) throw new ErroDaCifra();
    if (!conexao.bling_empresa_id) throw new ErroDoBling("sem_conexao");
    const escolha = escolherFase(estado, iniciado, deps);
    if (estado.fase === "aguardando_importar" && estado.ensaio_desde && iniciado.getTime() - Date.parse(estado.ensaio_desde) > ENSAIO_PARADO_DIAS * DIA_MS) {
      ctx.avisos.push({ tipo: "ensaio_parado" });
    }
    if (escolha) {
      r.fase = escolha.nome;
      await escolha.rodar(ctx);
    } else {
      r.fase = "pulado:nada_a_fazer";
    }
  } catch (e) {
    if (e instanceof GeracaoMudou) {
      // A configuração mudou no meio: a próxima chamada recomeça na geração nova.
      r.contagens.geracao_mudou = 1;
    } else if (e instanceof ErroDaCifra) {
      falhou = true;
      r.erro = "cifra_indisponivel";
    } else if (e instanceof ErroDoBling) {
      if (e.codigo === "limite_diario") {
        patch.bloqueado_dia_desde = estado.bloqueado_dia_desde ?? relogio().toISOString();
        patch.proximo_teste_em = cli.proximoTeste();
        r.erro = "limite_diario";
      } else if (e.codigo === "teto_diario" || e.codigo === "orcamento") {
        // Fim normal da execução: o dia (ou o orçamento) acabou.
      } else if (e.codigo === "precisa_reconectar" || e.codigo === "desconectada") {
        ctx.avisos.push({ tipo: "reconectar" });
        r.erro = e.codigo;
      } else {
        falhou = true;
        r.erro = e.status ? `${e.codigo}:${e.status}` : e.codigo;
      }
    } else {
      falhou = true;
      r.erro = "interno";
      logger.error("bling.execucao_falhou", { organizationId: orgId, fase: r.fase, error: mensagemDoErro(e) });
    }
  }

  if (cli.liberouLimiteDiario) {
    patch.bloqueado_dia_desde = null;
    patch.proximo_teste_em = null;
  } else if (cli.limiteDiario && !patch.proximo_teste_em) {
    patch.bloqueado_dia_desde = estado.bloqueado_dia_desde ?? relogio().toISOString();
    patch.proximo_teste_em = cli.proximoTeste();
  }

  const falhas = falhou ? Number(estado.falhas_seguidas ?? 0) + 1 : 0;
  patch.falhas_seguidas = falhas;
  patch.uso_chamadas = uso + cli.uso.chamadas;
  if (r.erro) {
    patch.ultimo_erro = r.erro;
    patch.ultimo_erro_em = relogio().toISOString();
  }
  if (falhas >= FALHAS_PARA_AVISO) ctx.avisos.push({ tipo: "falhas", n: falhas });
  if (diasNoTeto >= DIAS_NO_TETO_PARA_AVISO) ctx.avisos.push({ tipo: "teto_diario", n: diasNoTeto });

  await soltarAluguel(db, orgId, patch);
  r.chamadas = cli.uso.chamadas;
  r.efeito = ctx.efeito;

  const tipos = new Set(ctx.avisos.map((a) => a.tipo));
  for (const a of ctx.avisos.filter((x, i, l) => l.findIndex((y) => y.tipo === x.tipo) === i)) await avisar(db, orgId, a);
  const resolvidos: Parameters<typeof resolverAvisos>[2] = [];
  if (!falhou && !tipos.has("falhas")) resolvidos.push("falhas");
  if (!tipos.has("reconectar")) resolvidos.push("reconectar");
  if (diasNoTeto === 0) resolvidos.push("teto_diario");
  if (estado.fase !== "aguardando_importar") resolvidos.push("ensaio_parado");
  if (!Object.values(estado.mapa_lojas ?? {}).includes("pendente")) resolvidos.push("loja_pendente");
  await resolverAvisos(db, orgId, resolvidos.filter((t) => !tipos.has(t)));

  if (estado.importado_em) await filaDoFunil(db, orgId, r);
  await registrar(db, r, iniciado, relogio());
  return r;
}

