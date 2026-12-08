import { beforeEach, describe, expect, it, vi } from "vitest";

// ingest.ts importa @/lib/audit (→ supabase/server → validação de env);
// o mock corta a cadeia sem tocar no que está sob teste.
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

// O que a ingestão entrega ao pós-entrada é o que se mede aqui; os efeitos em si
// têm os próprios testes (`tests/unit/pos-entrada-efeitos-do-canal.test.ts`).
const entregues = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock("@/lib/channels/pos-entrada", () => ({
  aplicarEfeitosPosEntrada: async (_admin: unknown, args: Record<string, unknown>) => {
    entregues.push(args);
  },
}));

import {
  dispatchWahaEvent,
  remetenteDoEvento,
  type WahaEnvelope,
  type WahaPayload,
} from "@/lib/waha/ingest";

/**
 * O REMETENTE DO EVENTO chega ao desvio da entrada (critérios 253 e 255).
 *
 * A confirmação de telefone por mensagem recebida (`lib/confirmacao-por-mensagem/`)
 * precisa de três coisas que só o evento sabe: o `chatId`, o número que vem junto de
 * um `@lid` e se a mensagem foi ENCAMINHADA. O `isForwarded` nunca tinha sido lido
 * no repositório; a fixture abaixo é a forma NOWEB (Baileys cru em
 * `_data.message.<tipo>.contextInfo`), o mesmo contexto de onde `contextoDoBaileys`
 * já lia a citação.
 *
 * Entra pelo caminho de produção (`dispatchWahaEvent`), com o mesmo dublê de banco
 * de `ingest-citacao.test.ts`.
 */

interface LinhaMessage {
  id: string;
  organization_id: string;
  conversation_id?: string | null;
  external_id: string | null;
  direction?: string;
  body?: string | null;
  sent_via?: string;
  status?: string;
  metadata?: Record<string, unknown>;
  reply_to_message_id?: string | null;
  [k: string]: unknown;
}

interface Duplo {
  admin: unknown;
  messages: LinhaMessage[];
  rpcs: Array<{ fn: string; args: Record<string, unknown> }>;
}

/** Admin de mentira com um "banco" em memória só de `messages`. */
function bancoDeMentira(preexistentes: Array<Partial<LinhaMessage>> = []): Duplo {
  const messages: LinhaMessage[] = preexistentes.map((m, i) => ({
    id: `pre-${i + 1}`,
    organization_id: "org-1",
    external_id: null,
    ...m,
  }));
  const rpcs: Array<{ fn: string; args: Record<string, unknown> }> = [];

  const consulta = (nome: string) => {
    const filtros: Array<[string, unknown]> = [];
    const diferentes: Array<[string, unknown]> = [];
    // `%\_<bare>` → casa qualquer `external_id` que TERMINE com `_<bare>`
    // (o LIKE de sufixo da resolução; ver `resolverMensagemCitada`).
    let sufixo: string | null = null;
    let externos: string[] | null = null;

    const casam = () => {
      if (nome !== "messages") return [];
      return messages.filter(
        (m) =>
          filtros.every(([c, v]) => (Array.isArray(v) ? v.includes(m[c]) : (m[c] ?? null) === v)) &&
          diferentes.every(([c, v]) => m[c] !== v) &&
          (externos === null || (m.external_id !== null && externos.includes(m.external_id))) &&
          (sufixo === null ||
            (typeof m.external_id === "string" && m.external_id.endsWith(sufixo))),
      );
    };

    const q = {
      eq(coluna: string, valor: unknown) {
        filtros.push([coluna, valor]);
        return q;
      },
      in(coluna: string, valores: string[]) {
        if (coluna === "external_id") externos = valores;
        else filtros.push([coluna, valores]);
        return q;
      },
      is(coluna: string, valor: unknown) {
        filtros.push([coluna, valor]);
        return q;
      },
      neq(coluna: string, valor: unknown) {
        diferentes.push([coluna, valor]);
        return q;
      },
      like(coluna: string, padrao: string) {
        if (coluna === "external_id" && padrao.startsWith("%\\_")) sufixo = "_" + padrao.slice(3);
        return q;
      },
      gte() {
        return q;
      },
      order() {
        return q;
      },
      limit() {
        return q;
      },
      then(ok: (v: unknown) => unknown) {
        // `ehEcoDeEnvioNosso` lê uma LISTA (sem `.maybeSingle()`) no caminho
        // fromMe; responder no formato certo mantém o caminho inteiro exercido.
        return Promise.resolve(ok({ data: casam(), error: null }));
      },
      async maybeSingle() {
        return { data: casam()[0] ?? null, error: null };
      },
    };
    return q;
  };

  const tabela = (nome: string) => ({
    select: () => consulta(nome),
    insert: (linha: Record<string, unknown>) => ({
      select: () => ({
        async maybeSingle() {
          if (nome !== "messages") return { data: { id: "x" }, error: null };
          const externo = linha.external_id as string | null;
          const colide =
            externo !== null &&
            messages.some(
              (m) => m.organization_id === linha.organization_id && m.external_id === externo,
            );
          if (colide) {
            return {
              data: null,
              error: {
                code: "23505",
                message: 'duplicate key value violates "messages_org_external_id_unique"',
              },
            };
          }
          const nova = { id: `msg-${messages.length + 1}`, ...linha } as LinhaMessage;
          messages.push(nova);
          return { data: { id: nova.id }, error: null };
        },
      }),
    }),
    // Encadeável em qualquer profundidade/ordem — `pausarIaPorAtendimentoManual`
    // (`lib/escalacao/atendimento-manual.ts`) faz `.update(...).eq().eq()`.
    update: () => {
      const encadeavel: { error: null; eq: () => typeof encadeavel; in: () => typeof encadeavel } =
        {
          error: null,
          eq: () => encadeavel,
          in: () => encadeavel,
        };
      return encadeavel;
    },
  });

  const admin = {
    from: (nome: string) => tabela(nome),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      if (fn === "fn_upsert_wa_contact") return { data: "contato-1", error: null };
      if (fn === "fn_upsert_wa_conversation") return { data: "conversa-1", error: null };
      return { data: null, error: null };
    },
  };

  return { admin, messages, rpcs };
}

const SESSION = { id: "sessao-1", organization_id: "org-1" };
const CHAT = "5511987654321@c.us";

function envelope(payload: WahaPayload): WahaEnvelope {
  return { event: "message.any", session: "default", payload };
}

/** NOWEB: texto encaminhado — `extendedTextMessage.contextInfo.isForwarded`. */
const ENCAMINHADA_NOWEB: WahaPayload = {
  id: `false_${CHAT}_3EB0ENCAMINHADA01`,
  from: CHAT,
  fromMe: false,
  body: "Confirmar meu cadastro no Sistema X: ABCD-2345",
  timestamp: 1_760_000_000,
  _data: {
    key: { remoteJid: CHAT, fromMe: false, id: "3EB0ENCAMINHADA01" },
    message: {
      extendedTextMessage: {
        text: "Confirmar meu cadastro no Sistema X: ABCD-2345",
        contextInfo: { isForwarded: true, forwardingScore: 1 },
      },
    },
  },
};

/** NOWEB: remetente em modo privacidade (`@lid`) com o número no `remoteJidAlt`. */
const LID = "123456789012345@lid";
const DE_LID_NOWEB: WahaPayload = {
  id: `false_${LID}_3EB0DOLID000001`,
  from: LID,
  fromMe: false,
  body: "Confirmar meu cadastro no Sistema X: ABCD-2345",
  timestamp: 1_760_000_000,
  _data: {
    key: {
      remoteJid: LID,
      remoteJidAlt: "5521987654321@s.whatsapp.net",
      fromMe: false,
      id: "3EB0DOLID000001",
    },
    message: { conversation: "Confirmar meu cadastro no Sistema X: ABCD-2345" },
  },
};

beforeEach(() => {
  entregues.length = 0;
});

describe("remetenteDoEvento", () => {
  it("encaminhada (fixture NOWEB com `isForwarded`)", () => {
    expect(remetenteDoEvento(ENCAMINHADA_NOWEB, CHAT)).toEqual({
      jid: CHAT,
      telefoneDoEvento: null,
      encaminhada: true,
    });
  });

  it("@lid: o número do próprio evento, não encaminhada", () => {
    expect(remetenteDoEvento(DE_LID_NOWEB, LID)).toEqual({
      jid: LID,
      telefoneDoEvento: "+5521987654321",
      encaminhada: false,
    });
  });

  it("sem `contextInfo`: não encaminhada", () => {
    expect(
      remetenteDoEvento({ ...ENCAMINHADA_NOWEB, _data: { message: { conversation: "oi" } } }, CHAT)
        .encaminhada,
    ).toBe(false);
  });
});

describe("a ingestão entrega o remetente ao pós-entrada", () => {
  it("mensagem encaminhada: `remetente.encaminhada` e a sessão", async () => {
    const { admin } = bancoDeMentira();
    await dispatchWahaEvent(admin as never, SESSION as never, envelope(ENCAMINHADA_NOWEB), "req-1");
    expect(entregues).toHaveLength(1);
    expect(entregues[0]).toMatchObject({
      channelSessionId: "sessao-1",
      remetente: { jid: CHAT, telefoneDoEvento: null, encaminhada: true },
    });
  });

  it("@lid: o número do evento vai junto", async () => {
    const { admin } = bancoDeMentira();
    await dispatchWahaEvent(admin as never, SESSION as never, envelope(DE_LID_NOWEB), "req-1");
    expect(entregues[0]).toMatchObject({
      remetente: { jid: LID, telefoneDoEvento: "+5521987654321", encaminhada: false },
    });
  });
});
