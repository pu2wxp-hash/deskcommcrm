import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EntradaDeMensagem } from "@/lib/channels/pos-entrada";
import type * as Modulos from "@/lib/instalacao/modulos";

/**
 * A MENSAGEM DE CONFIRMAÇÃO NÃO VIRA TRABALHO COMERCIAL (critério 254), pela
 * entrada inteira (`aplicarEfeitosPosEntrada`) e com o desvio de verdade
 * (`lib/confirmacao-por-mensagem/desvio.ts`), mesmo molde de
 * `pesquisa-de-satisfacao-na-entrada.test.ts`.
 *
 *   - com a frase e o código: anota a mensagem, nenhum negócio, follow-up,
 *     dreno de eventos nem turno do agente; a conversa volta a ser encerrada e
 *     a auditoria do reencerramento leva o motivo PRÓPRIO, não o da satisfação;
 *   - quando já havia outra mensagem no episódio: anota e não comercializa,
 *     mas não encerra um atendimento de verdade;
 *   - sem a frase: o caminho de sempre (o negócio nasce, o agente é chamado);
 *   - a ordem dos desvios: a Ouvidoria continua primeiro.
 *
 * ─── SABOTAGEM ──────────────────────────────────────────────────────────────
 *   - tirar a entrada da lista `DESVIOS_DA_ENTRADA`: o primeiro caso acusa;
 *   - passar `REENCERRA_A_SATISFACAO` no desvio: o caso da auditoria acusa;
 *   - deixar de passar `remetente` em `desviadaPorModulo`: o primeiro caso acusa.
 */

const audit = vi.fn<(registro: Record<string, unknown>) => Promise<void>>(async () => {});
const garantirLeadDaConversa = vi.fn(async () => ({ criado: true, leadId: "lead-1" }) as never);
const acelerarFollowupDoInbound = vi.fn(async () => {});
const drenarEventosDoInbound = vi.fn(async () => {});

vi.mock("@/lib/audit", () => ({
  audit: (registro: Record<string, unknown>) => audit(registro),
}));
vi.mock("@/lib/leads/encerramento", () => ({
  encerraDemanda: vi.fn(async () => ({ lead: {}, jaEstava: false })),
}));
vi.mock("@/lib/leads/nascimento-do-lead", () => ({
  garantirLeadDaConversa: (...a: unknown[]) => garantirLeadDaConversa(...(a as [])),
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/dev/kick-local-pipeline", () => ({
  acelerarFollowupDoInbound: (...a: unknown[]) => acelerarFollowupDoInbound(...(a as [])),
  drenarEventosDoInbound: (...a: unknown[]) => drenarEventosDoInbound(...(a as [])),
}));
vi.mock("@/lib/escalacao/numero-interno-de-aviso", () => ({
  ehContatoDoNumeroInterno: vi.fn(async () => false),
}));
// Só a confirmação ligada: a Ouvidoria (módulo de tabela) fica de fora, e o resto
// do arquivo de módulos é o de verdade.
vi.mock("@/lib/instalacao/modulos", async (original) => ({
  ...(await original<typeof Modulos>()),
  moduloLigadoComMemo: vi.fn(
    async (_db: unknown, modulo: string) => modulo === "confirmacao_por_mensagem",
  ),
}));

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const SESSAO = "bbbbbbbb-0000-4000-8000-000000000001";
const CONFIG = JSON.stringify({
  organization_id: ORG,
  channel_session_id: SESSAO,
  frase: "Confirmar meu cadastro no Sistema X",
});
const REVISAO = 1;

let episodio: Array<{ id: string }> = [];
let metadataGravado: Array<Record<string, unknown>> = [];
let rpcChamadas: Array<{ nome: string; args: Record<string, unknown> }> = [];

/** Elo encadeável mínimo do PostgREST, com o efeito no `await`/`maybeSingle`. */
interface Elo {
  eq(coluna: string, valor: unknown): Elo;
  neq(coluna: string, valor: unknown): Elo;
  gt(coluna: string, valor: unknown): Elo;
  gte(coluna: string, valor: unknown): Elo;
  lte(coluna: string, valor: unknown): Elo;
  in(coluna: string, valor: unknown): Elo;
  is(coluna: string, valor: unknown): Elo;
  not(coluna: string, op: string, valor: unknown): Elo;
  order(coluna: string, opcoes?: unknown): Elo;
  limit(n: number): Elo;
  select(colunas?: string): Elo;
  maybeSingle(): Promise<{ data: unknown; error: null }>;
  then(resolve: (v: { data: unknown; error: null }) => void): Promise<void>;
}

function elo(unica: () => unknown, lista: (filtros: Record<string, unknown>) => unknown[]): Elo {
  const filtros: Record<string, unknown> = {};
  const q: Elo = {
    eq: (coluna, valor) => {
      filtros[coluna] = valor;
      return q;
    },
    neq: () => q,
    gt: (coluna, valor) => {
      filtros[`${coluna}>`] = valor;
      return q;
    },
    gte: () => q,
    lte: () => q,
    in: () => q,
    is: () => q,
    not: () => q,
    order: () => q,
    limit: () => q,
    select: () => q,
    async maybeSingle() {
      return { data: unica(), error: null };
    },
    then(resolve) {
      return Promise.resolve({ data: lista(filtros), error: null }).then(resolve);
    },
  };
  return q;
}

const admin = {
  from(tabela: string) {
    return {
      select: (colunas?: string) =>
        elo(
          () => {
            if (tabela === "platform_config") return { valor: CONFIG };
            if (tabela === "messages" && colunas === "metadata") return { metadata: {} };
            if (tabela === "conversations" && colunas?.includes("current_demanda_id")) {
              return { status: "open", service_revision: REVISAO, current_demanda_id: "demanda-1" };
            }
            if (tabela === "demandas") return { id: "demanda-1", revision: 1, fechada_em: null };
            if (tabela === "contacts") return { is_personal: false };
            if (tabela === "channel_sessions") return { metadata: {} };
            return null;
          },
          (filtros) => {
            if (tabela === "messages" && filtros.service_revision === REVISAO) return episodio;
            return [];
          },
        ),
      update(payload: Record<string, unknown>) {
        if (tabela === "messages")
          metadataGravado.push(payload.metadata as Record<string, unknown>);
        return elo(
          () => null,
          () => (tabela === "messages" ? [{ id: "msg-do-cliente" }] : []),
        );
      },
    };
  },
  async rpc(nome: string, args: Record<string, unknown>) {
    rpcChamadas.push({ nome, args });
    return { data: null, error: null };
  },
} as never;

function entrada(texto: string): EntradaDeMensagem {
  return {
    organizationId: ORG,
    contactId: "contato-1",
    conversationId: "conversa-1",
    messageId: "msg-do-cliente",
    channelSessionId: SESSAO,
    texto,
    nomeDoContato: "Cliente",
    requestId: "req-1",
    origem: "waha_webhook",
    remetente: { jid: "5511987654321@c.us", telefoneDoEvento: null, encaminhada: false },
  };
}

async function rodar(texto: string) {
  const { aplicarEfeitosPosEntrada } = await import("@/lib/channels/pos-entrada");
  await aplicarEfeitosPosEntrada(admin, entrada(texto));
}

const turnosPedidos = () =>
  rpcChamadas.filter((c) => c.args.p_event_type === "ai_agent.dispatch_requested");
const reencerramentos = () => rpcChamadas.filter((c) => c.nome === "fn_service_status");
const MENSAGEM = "Confirmar meu cadastro no Sistema X: ABCD-2345";

beforeEach(() => {
  episodio = [{ id: "msg-do-cliente" }];
  metadataGravado = [];
  rpcChamadas = [];
  audit.mockClear();
  garantirLeadDaConversa.mockClear();
  acelerarFollowupDoInbound.mockClear();
  drenarEventosDoInbound.mockClear();
});

describe("a mensagem de confirmação (critério 254)", () => {
  it("anota, encerra de novo e não acorda nada comercial", async () => {
    await rodar(MENSAGEM);

    expect(metadataGravado).toEqual([
      { confirmacao_por_mensagem: { token: "ABCD2345", numero: "+5511987654321" } },
    ]);
    expect(garantirLeadDaConversa, "nenhum negócio").not.toHaveBeenCalled();
    expect(acelerarFollowupDoInbound, "follow-up do inbound não anda").not.toHaveBeenCalled();
    expect(drenarEventosDoInbound).not.toHaveBeenCalled();
    expect(turnosPedidos(), "o agente não é chamado").toHaveLength(0);
    expect(reencerramentos()).toEqual([
      {
        nome: "fn_service_status",
        args: { p_org: ORG, p_conversation: "conversa-1", p_status: "closed", p_expected: REVISAO },
      },
    ]);
  });

  it("a auditoria do reencerramento leva o motivo próprio, não o da satisfação", async () => {
    await rodar(MENSAGEM);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "demanda.encerrada",
        metadata: expect.objectContaining({
          motivo: "confirmacao_de_telefone_por_mensagem",
          actor_id: "confirmacao-por-mensagem",
        }),
      }),
    );
    expect(JSON.stringify(audit.mock.calls)).not.toContain("nota_da_pesquisa_de_satisfacao");
  });

  it("com outra mensagem no episódio: anota e não comercializa, mas não encerra o atendimento", async () => {
    episodio = [{ id: "msg-anterior" }, { id: "msg-do-cliente" }];
    await rodar(MENSAGEM);
    expect(metadataGravado).toHaveLength(1);
    expect(garantirLeadDaConversa).not.toHaveBeenCalled();
    expect(reencerramentos()).toHaveLength(0);
  });

  it("sem a frase: o caminho de sempre", async () => {
    await rodar("Oi, quero saber o preço");
    expect(metadataGravado).toHaveLength(0);
    expect(garantirLeadDaConversa).toHaveBeenCalled();
    expect(reencerramentos()).toHaveLength(0);
  });
});

describe("a ordem dos desvios", () => {
  it("a Ouvidoria continua primeiro; a confirmação entra depois dela", async () => {
    const { DESVIOS_DA_ENTRADA } = await import("@/lib/modulos/desvios-da-entrada");
    expect(DESVIOS_DA_ENTRADA.map((d) => d.modulo)).toEqual([
      "ouvidoria",
      "confirmacao_por_mensagem",
    ]);
  });
});
