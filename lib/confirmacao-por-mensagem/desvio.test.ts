import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import type { SupabaseClient } from "@supabase/supabase-js";

import type { MensagemDeEntrada } from "@/lib/modulos/desvios-da-entrada";

import type { ConfiguracaoDaConfirmacao } from "./configuracao";
import { atenderConfirmacaoPorMensagem, portasDoDesvio, type PortasDoDesvio } from "./desvio";

/**
 * Critério 253 — o desvio da entrada, com as portas simuladas. A parte que é do
 * banco (a escrita condicional, a consulta pelo índice, a redação LGPD) está em
 * `tests/invariants/confirmacao-por-mensagem.test.ts`.
 *
 * Critério 255, metade do desvio: nenhuma porta lê a ficha do contato. O número
 * sai só de `mensagem.remetente`; uma ficha com outro telefone não tem por onde
 * entrar.
 */
const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const OUTRA_ORG = "aaaaaaaa-0000-4000-8000-000000000002";
const SESSAO = "bbbbbbbb-0000-4000-8000-000000000001";
const OUTRA_SESSAO = "bbbbbbbb-0000-4000-8000-000000000002";
const CONFIG: ConfiguracaoDaConfirmacao = {
  organizationId: ORG,
  channelSessionId: SESSAO,
  frase: "Confirmar meu cadastro no Sistema X",
};

function mensagem(extra: Partial<MensagemDeEntrada> = {}): MensagemDeEntrada {
  return {
    organizationId: ORG,
    conversationId: "cccccccc-0000-4000-8000-000000000001",
    contactId: "dddddddd-0000-4000-8000-000000000001",
    messageId: "eeeeeeee-0000-4000-8000-000000000001",
    texto: "Confirmar meu cadastro no Sistema X: ABCD-2345",
    channelSessionId: SESSAO,
    remetente: { jid: "5511987654321@c.us", telefoneDoEvento: null, encaminhada: false },
    ...extra,
  };
}

let portas: PortasDoDesvio & {
  anotar: ReturnType<typeof vi.fn>;
  reencerrar: ReturnType<typeof vi.fn>;
};
const admin = {} as SupabaseClient;

beforeEach(() => {
  portas = {
    lerConfiguracao: vi.fn(async () => CONFIG),
    anotar: vi.fn(async () => true),
    reencerrar: vi.fn(async () => true),
  };
});

describe("assume a mensagem", () => {
  it("na sessão e organização escolhidas, com a frase e o código: anota e reencerra", async () => {
    const r = await atenderConfirmacaoPorMensagem(admin, mensagem(), portas);
    expect(r).toEqual({ tratado: true, motivo: "codigo_anotado" });
    expect(portas.anotar).toHaveBeenCalledWith(ORG, "eeeeeeee-0000-4000-8000-000000000001", {
      token: "ABCD2345",
      numero: "+5511987654321",
    });
    expect(portas.reencerrar).toHaveBeenCalledWith({
      organizationId: ORG,
      conversationId: "cccccccc-0000-4000-8000-000000000001",
      contactId: "dddddddd-0000-4000-8000-000000000001",
      messageId: "eeeeeeee-0000-4000-8000-000000000001",
    });
  });

  it("@lid sem número no evento: assume e anota `numero: null` (ilegível)", async () => {
    const r = await atenderConfirmacaoPorMensagem(
      admin,
      mensagem({
        remetente: { jid: "123456789012345@lid", telefoneDoEvento: null, encaminhada: false },
      }),
      portas,
    );
    expect(r.tratado).toBe(true);
    expect(portas.anotar.mock.calls[0]![2]).toEqual({ token: "ABCD2345", numero: null });
  });
});

describe("não assume (caminho de sempre)", () => {
  const casos: Array<[string, Partial<MensagemDeEntrada>, string]> = [
    ["sem a frase", { texto: "Meu código é ABCD-2345" }, "sem_codigo"],
    [
      "menos de 8 caracteres válidos",
      { texto: "Confirmar meu cadastro no Sistema X: ABCD-23" },
      "sem_codigo",
    ],
    [
      "encaminhada",
      { remetente: { jid: "5511987654321@c.us", telefoneDoEvento: null, encaminhada: true } },
      "encaminhada",
    ],
    ["de outra sessão", { channelSessionId: OUTRA_SESSAO }, "outra_sessao"],
    ["de outra organização", { organizationId: OUTRA_ORG }, "outra_sessao"],
    [
      "de canal sem remetente (API da Meta, Zernio)",
      { remetente: undefined },
      "canal_sem_remetente",
    ],
    ["sem id de mensagem (reentrega)", { messageId: null }, "mensagem_sem_id"],
  ];
  for (const [nome, extra, motivo] of casos) {
    it(nome, async () => {
      const r = await atenderConfirmacaoPorMensagem(admin, mensagem(extra), portas);
      expect(r).toEqual({ tratado: false, motivo });
      expect(portas.anotar).not.toHaveBeenCalled();
      expect(portas.reencerrar).not.toHaveBeenCalled();
    });
  }

  it("não configurado", async () => {
    portas.lerConfiguracao = vi.fn(async () => null);
    expect(await atenderConfirmacaoPorMensagem(admin, mensagem(), portas)).toEqual({
      tratado: false,
      motivo: "nao_configurada",
    });
  });

  it("a anotação falhou: não some com a mensagem", async () => {
    portas.anotar.mockResolvedValueOnce(false);
    expect(await atenderConfirmacaoPorMensagem(admin, mensagem(), portas)).toEqual({
      tratado: false,
      motivo: "anotacao_falhou",
    });
    expect(portas.reencerrar).not.toHaveBeenCalled();
  });

  it("nunca lança: erro de banco vira `tratado: false`", async () => {
    portas.lerConfiguracao = vi.fn(async () => {
      throw new Error("08006");
    });
    expect(await atenderConfirmacaoPorMensagem(admin, mensagem(), portas)).toEqual({
      tratado: false,
      motivo: "erro",
    });
  });
});

describe("a escrita da anotação é condicional e preserva o resto do `metadata`", () => {
  function bancoFalso(leituras: Array<Record<string, unknown>>, linhasGravadas: number[]) {
    const updates: Array<{
      valor: Record<string, unknown>;
      filtros: Array<[string, string, unknown]>;
    }> = [];
    let leitura = 0;
    let escrita = 0;
    const db = {
      from() {
        return {
          select() {
            const q = {
              eq: () => q,
              maybeSingle: async () => ({
                data: { metadata: leituras[Math.min(leitura++, leituras.length - 1)] },
                error: null,
              }),
            };
            return q;
          },
          update(valor: Record<string, unknown>) {
            const filtros: Array<[string, string, unknown]> = [];
            const q = {
              eq: (c: string, v: unknown) => (filtros.push(["eq", c, v]), q),
              is: (c: string, v: unknown) => (filtros.push(["is", c, v]), q),
              select: async () => {
                updates.push({ valor, filtros });
                const n = linhasGravadas[escrita++] ?? 0;
                return { data: Array.from({ length: n }, () => ({ id: "x" })), error: null };
              },
            };
            return q;
          },
        };
      },
    } as unknown as SupabaseClient;
    return { db, updates };
  }

  it("mescla a chave no que foi lido e condiciona no `metadata` lido e na chave ausente", async () => {
    const { db, updates } = bancoFalso([{ sentimento: "neutro" }], [1]);
    const ok = await portasDoDesvio(db).anotar(ORG, "m1", {
      token: "ABCD2345",
      numero: "+5511987654321",
    });
    expect(ok).toBe(true);
    expect(updates[0]!.valor).toEqual({
      metadata: {
        sentimento: "neutro",
        confirmacao_por_mensagem: { token: "ABCD2345", numero: "+5511987654321" },
      },
    });
    expect(updates[0]!.filtros).toContainEqual(["is", "metadata->confirmacao_por_mensagem", null]);
    expect(updates[0]!.filtros).toContainEqual([
      "eq",
      "metadata",
      JSON.stringify({ sentimento: "neutro" }),
    ]);
    expect(updates[0]!.filtros).toContainEqual(["eq", "organization_id", ORG]);
  });

  it("outro escritor mexeu no meio: relê e tenta de novo, sem apagar o que ele gravou", async () => {
    const { db, updates } = bancoFalso([{}, { sentimento: "positivo" }], [0, 1]);
    expect(await portasDoDesvio(db).anotar(ORG, "m1", { token: "ABCD2345", numero: null })).toBe(
      true,
    );
    expect(updates).toHaveLength(2);
    expect(updates[1]!.valor).toEqual({
      metadata: {
        sentimento: "positivo",
        confirmacao_por_mensagem: { token: "ABCD2345", numero: null },
      },
    });
  });

  it("já anotada (reentrega): conta como gravada e não escreve", async () => {
    const { db, updates } = bancoFalso(
      [{ confirmacao_por_mensagem: { token: "ABCD2345", numero: null } }],
      [],
    );
    expect(await portasDoDesvio(db).anotar(ORG, "m1", { token: "ABCD2345", numero: null })).toBe(
      true,
    );
    expect(updates).toHaveLength(0);
  });

  it("disputa que não acaba: desiste depois de 3 tentativas", async () => {
    const { db, updates } = bancoFalso([{}], [0, 0, 0]);
    expect(await portasDoDesvio(db).anotar(ORG, "m1", { token: "ABCD2345", numero: null })).toBe(
      false,
    );
    expect(updates).toHaveLength(3);
  });
});
