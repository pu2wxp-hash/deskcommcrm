import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

/**
 * Confirmação de telefone por mensagem recebida — a parte que é do BANCO.
 * Sem migration: a anotação mora em `messages.metadata`, e tudo aqui roda contra
 * o `baseline.sql` como ele já é.
 *
 *   - critério 253: a escrita da anotação é condicional e atômica. As instruções
 *     abaixo são as que o PostgREST monta a partir de `anotarNaMensagem`
 *     (`lib/confirmacao-por-mensagem/desvio.ts`): `.is("metadata->chave", null)`
 *     vira `metadata->'chave' IS NULL` e `.eq("metadata", lido)` vira
 *     `metadata = '<lido>'`. Preserva o que outro escritor gravou; perde a corrida
 *     quando alguém escreveu no meio; não grava duas vezes;
 *   - critério 256: a conferência acha pelo token, só na organização, sessão e
 *     direção certas, nas últimas 24 h, o menor `created_at` primeiro — e o
 *     plano usa `idx_messages_org_direction_sent` (o `explain` sai no log);
 *   - critério 260: anonimizar o contato zera a anotação.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error(
    "TEST_DB_CONTAINER not set — rode esta suíte via `pnpm test:db` (scripts/test-db.sh)",
  );
}
const containerName: string = container;

function sql(query: string): string {
  return execFileSync(
    "docker",
    [
      "exec",
      "-i",
      containerName,
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-tA",
      "-f",
      "-",
    ],
    { input: query, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}

const CHAVE = "confirmacao_por_mensagem";

function cenario() {
  const org = randomUUID();
  const sessao = randomUUID();
  const contato = randomUUID();
  const conversa = randomUUID();
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${org}', 'conf-${org}', 'Confirmação', 'Confirmação');
    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, status)
      values ('${sessao}', '${org}', 'conf-${sessao.slice(0, 8)}', '\\x00'::bytea, 'WORKING');
    insert into public.contacts (id, organization_id, display_name, phone_number)
      values ('${contato}', '${org}', 'Pessoa de Teste', '+5511987654321');
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
      values ('${conversa}', '${org}', '${contato}', '${sessao}', 'open');
  `);
  return { org, sessao, contato, conversa };
}

function mensagem(
  c: ReturnType<typeof cenario>,
  extra: {
    metadata?: Record<string, unknown>;
    direcao?: string;
    sessao?: string;
    conversa?: string;
    criadaHa?: string;
  } = {},
): string {
  const id = randomUUID();
  sql(`
    insert into public.messages
        (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, body, metadata, sent_at, created_at)
      values ('${id}', '${c.org}', '${extra.conversa ?? c.conversa}', '${extra.sessao ?? c.sessao}', '${c.contato}', 'text',
              '${extra.direcao ?? "inbound"}', 'Confirmar meu cadastro no Sistema X: ABCD-2345',
              '${JSON.stringify(extra.metadata ?? {})}'::jsonb,
              now() - interval '${extra.criadaHa ?? "0 seconds"}', now() - interval '${extra.criadaHa ?? "0 seconds"}');
  `);
  return id;
}

/** O UPDATE que o PostgREST executa para `anotarNaMensagem`. Devolve quantas linhas casaram. */
function anotar(
  org: string,
  id: string,
  lido: Record<string, unknown>,
  anotacao: Record<string, unknown>,
): number {
  const novo = JSON.stringify({ ...lido, [CHAVE]: anotacao });
  const saida = sql(`
    with gravadas as (
      update public.messages set metadata = '${novo}'::jsonb
       where organization_id = '${org}' and id = '${id}'
         and metadata->'${CHAVE}' is null
         and metadata = '${JSON.stringify(lido)}'
      returning id)
    select count(*) from gravadas;
  `);
  return Number(saida);
}

function metadataDe(id: string): Record<string, unknown> {
  return JSON.parse(sql(`select metadata from public.messages where id = '${id}';`)) as Record<
    string,
    unknown
  >;
}

/** A consulta que o PostgREST executa para `conferirTokens`. */
function conferencia(org: string, sessao: string, tokens: string[]): string {
  return `
    select created_at, metadata->'${CHAVE}' as anotacao
      from public.messages
     where organization_id = '${org}'
       and direction = 'inbound'
       and sent_at >= now() - interval '24 hours'
       and channel_session_id = '${sessao}'
       and (metadata->'${CHAVE}'->>'token') in (${tokens.map((t) => `'${t}'`).join(", ")})
     order by created_at asc
     limit 1000`;
}

describe("a anotação: escrita condicional que preserva o resto (critério 253)", () => {
  it("grava a chave mantendo o que já havia no metadata", () => {
    const c = cenario();
    const id = mensagem(c, { metadata: { sentimento: "neutro" } });
    expect(
      anotar(c.org, id, { sentimento: "neutro" }, { token: "ABCD2345", numero: "+5511987654321" }),
    ).toBe(1);
    expect(metadataDe(id)).toEqual({
      sentimento: "neutro",
      [CHAVE]: { token: "ABCD2345", numero: "+5511987654321" },
    });
  });

  it("outro escritor mexeu no metadata depois da leitura: a escrita não casa e não apaga o dele", () => {
    const c = cenario();
    const id = mensagem(c);
    sql(
      `update public.messages set metadata = metadata || '{"sentimento":"positivo"}' where id = '${id}';`,
    );
    expect(anotar(c.org, id, {}, { token: "ABCD2345", numero: null })).toBe(0);
    expect(metadataDe(id)).toEqual({ sentimento: "positivo" });
    // A nova tentativa, a partir da leitura nova, casa.
    expect(anotar(c.org, id, { sentimento: "positivo" }, { token: "ABCD2345", numero: null })).toBe(
      1,
    );
  });

  it("já anotada: a segunda escrita não casa (uso de uma vez só)", () => {
    const c = cenario();
    const id = mensagem(c);
    expect(anotar(c.org, id, {}, { token: "ABCD2345", numero: null })).toBe(1);
    const lido = metadataDe(id);
    expect(anotar(c.org, id, lido, { token: "WXYZ2345", numero: "+5521900000000" })).toBe(0);
    expect((metadataDe(id)[CHAVE] as { token: string }).token).toBe("ABCD2345");
  });

  it("a organização faz parte do filtro: o id certo noutra organização não casa", () => {
    const c = cenario();
    const outra = cenario();
    const id = mensagem(c);
    expect(anotar(outra.org, id, {}, { token: "ABCD2345", numero: null })).toBe(0);
  });
});

describe("a conferência (critério 256)", () => {
  it("acha pelo token, só na sessão e direção certas, nas últimas 24 h, o menor created_at primeiro", () => {
    const c = cenario();
    const outraSessao = randomUUID();
    const outraConversa = randomUUID();
    sql(`insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
           values ('${outraSessao}', '${c.org}', 'conf-${outraSessao.slice(0, 8)}', '\\x00'::bytea);
         insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
           values ('${outraConversa}', '${c.org}', '${c.contato}', '${outraSessao}', 'open');`);
    const anotacao = (token: string, numero: string | null) => ({ [CHAVE]: { token, numero } });
    mensagem(c, { metadata: anotacao("ABCD2345", "+5511987654321"), criadaHa: "10 minutes" });
    mensagem(c, { metadata: anotacao("ABCD2345", "+5521900000000"), criadaHa: "5 minutes" });
    mensagem(c, { metadata: anotacao("WXYZ2345", null), criadaHa: "25 hours" });
    mensagem(c, {
      metadata: anotacao("QRST2345", null),
      sessao: outraSessao,
      conversa: outraConversa,
    });
    mensagem(c, { metadata: anotacao("MNPQ2345", null), direcao: "outbound" });

    const linhas = sql(
      `${conferencia(c.org, c.sessao, ["ABCD2345", "WXYZ2345", "QRST2345", "MNPQ2345"])};`,
    )
      .split("\n")
      .filter(Boolean)
      .map(
        (l) => JSON.parse(l.slice(l.indexOf("|") + 1)) as { token: string; numero: string | null },
      );
    expect(linhas).toEqual([
      { token: "ABCD2345", numero: "+5511987654321" },
      { token: "ABCD2345", numero: "+5521900000000" },
    ]);
  });

  it("o plano usa idx_messages_org_direction_sent", () => {
    const c = cenario();
    // O cenário real: a organização de confirmação tem UMA sessão, e o histórico
    // dela cresce a cada cadastro. Sessão e organização deixam de separar alguma
    // coisa; o que separa é a janela de 24 h — e é ela que o índice
    // (organization_id, direction, sent_at) resolve. Histórico de 60 dias,
    // e nenhuma estatística inventada: `analyze` de verdade.
    sql(`
      insert into public.messages
          (organization_id, conversation_id, channel_session_id, contact_id, type, direction, body, sent_at, created_at)
        select '${c.org}', '${c.conversa}', '${c.sessao}', '${c.contato}', 'text', 'inbound', 'histórico',
               now() - (g * 20 || ' minutes')::interval, now() - (g * 20 || ' minutes')::interval
          from generate_series(80, 4400) g;
      analyze public.messages;
    `);
    mensagem(c, { metadata: { [CHAVE]: { token: "ABCD2345", numero: null } } });
    const plano = sql(`explain ${conferencia(c.org, c.sessao, ["ABCD2345"])};`);
    // O plano vai para a evidência do PR (`evidence/v121-confirmacao-por-mensagem/`).
    process.stdout.write(`\n--- explain da conferência (critério 256) ---\n${plano}\n---\n`);
    expect(plano).toContain("idx_messages_org_direction_sent");
  });
});

describe("LGPD (critério 260)", () => {
  it("anonimizar o contato zera a anotação", () => {
    const c = cenario();
    const id = mensagem(c, {
      metadata: { [CHAVE]: { token: "ABCD2345", numero: "+5511987654321" } },
    });
    sql(
      `select public.fn_lgpd_cascade_redact_contact('${c.org}', '${c.contato}', gen_random_uuid());`,
    );
    const depois = metadataDe(id);
    expect(depois[CHAVE]).toBeUndefined();
    expect(JSON.stringify(depois)).not.toContain("5511987654321");
  });
});
