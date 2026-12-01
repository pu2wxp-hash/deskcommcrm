import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

/**
 * F3 — a TRAVA DA D4.1: `fn_guarda_identidade_propria`, gatilho BEFORE INSERT em
 * `auth.identities` (migration 9510).
 *
 * Inserção DIRETA em `auth.identities` (como o GoTrue faz, dentro da transação
 * dele). O passo zero (`evidence/f3-login-unico/passo-zero/`) provou, num GoTrue
 * v2.196.0 de verdade, que o `raise` daqui vira `error=server_error` no
 * `redirect_to` sem gravar nada; este arquivo prova a REGRA, caso a caso, no
 * banco que o baseline produz.
 *
 * Critério 206 da especificação F3, um `it` por linha do critério.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode esta suíte via `pnpm test:db` (scripts/test-db.sh)");
}
const containerName: string = container;

function sql(query: string): string {
  return execFileSync(
    "docker",
    ["exec", "-i", containerName, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
    { input: query, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
}

/** Roda e devolve o erro do Postgres (ou `null` quando passou). */
function erroDe(query: string): string | null {
  try {
    sql(query);
    return null;
  } catch (e) {
    const err = e as { stderr?: string };
    return String(err.stderr ?? e);
  }
}

function novoUsuario(): string {
  const id = randomUUID();
  sql(`insert into auth.users (id, email) values ('${id}', '${id}@exemplo.test');`);
  return id;
}

function comIdentidadeEmail(id: string): string {
  sql(
    `insert into auth.identities (provider_id, user_id, identity_data, provider)
     values ('${id}', '${id}', '{"sub":"${id}"}'::jsonb, 'email');`,
  );
  return id;
}

function ligarCustom(id: string, provider = "custom:spy"): string {
  return `insert into auth.identities (provider_id, user_id, identity_data, provider)
          values ('externo-${id}-${provider}', '${id}', '{"sub":"externo"}'::jsonb, '${provider}');`;
}

function identidades(id: string): string {
  return sql(`select coalesce(string_agg(provider, ',' order by provider), '') from auth.identities where user_id = '${id}';`);
}

function pedir(id: string, provider = "custom:spy"): void {
  sql(`insert into public.pedidos_de_conexao_de_conta (user_id, provider) values ('${id}', '${provider}');`);
}

describe("F3 D4.1 — trava de identidade própria em auth.identities", () => {
  it("o gatilho existe, é BEFORE INSERT e chama a função da trava", () => {
    expect(
      sql(`select pg_get_triggerdef(t.oid) from pg_trigger t
            where t.tgrelid = 'auth.identities'::regclass and t.tgname = 'trg_guarda_identidade_propria';`),
    ).toMatch(/BEFORE INSERT ON auth\.identities FOR EACH ROW EXECUTE FUNCTION (public\.)?fn_guarda_identidade_propria\(\)/);
  });

  it("usuário novo, sem identidade nenhuma → aceita", () => {
    const id = novoUsuario();
    expect(erroDe(ligarCustom(id))).toBeNull();
    expect(identidades(id)).toBe("custom:spy");
  });

  it("usuário com identidade `email` e SEM pedido → recusa, e nada é gravado", () => {
    const id = comIdentidadeEmail(novoUsuario());
    expect(erroDe(ligarCustom(id))).toMatch(/identidade_propria_recusada/);
    expect(identidades(id)).toBe("email");
  });

  it("com pedido válido → aceita e CONSOME o pedido", () => {
    const id = comIdentidadeEmail(novoUsuario());
    pedir(id);
    expect(erroDe(ligarCustom(id))).toBeNull();
    expect(identidades(id)).toBe("custom:spy,email");
    expect(
      sql(`select count(*) filter (where usado_em is not null) || '/' || count(*)
             from public.pedidos_de_conexao_de_conta where user_id = '${id}';`),
    ).toBe("1/1");
  });

  it("o pedido é do PROVEDOR: pedido para outro provedor não abre este", () => {
    const id = comIdentidadeEmail(novoUsuario());
    pedir(id, "custom:outro");
    expect(erroDe(ligarCustom(id, "custom:spy"))).toMatch(/identidade_propria_recusada/);
    expect(identidades(id)).toBe("email");
  });

  it("pedido VENCIDO → recusa", () => {
    const id = comIdentidadeEmail(novoUsuario());
    sql(`insert into public.pedidos_de_conexao_de_conta (user_id, provider, created_at, expira_em)
         values ('${id}', 'custom:spy', now() - interval '10 minutes', now() - interval '5 minutes');`);
    expect(erroDe(ligarCustom(id))).toMatch(/identidade_propria_recusada/);
    expect(identidades(id)).toBe("email");
  });

  it("pedido JÁ USADO → recusa (uso único)", () => {
    const id = comIdentidadeEmail(novoUsuario());
    sql(`insert into public.pedidos_de_conexao_de_conta (user_id, provider, usado_em)
         values ('${id}', 'custom:spy', now());`);
    expect(erroDe(ligarCustom(id))).toMatch(/identidade_propria_recusada/);
    expect(identidades(id)).toBe("email");
  });

  it("admin da plataforma, MESMO com pedido válido → recusa, e o pedido segue intacto", () => {
    const id = comIdentidadeEmail(novoUsuario());
    sql(`insert into public.platform_admins (user_id, granted_by, granted_at, scope, mfa_required, reason)
         values ('${id}', '${id}', now(), 'full', false, 'teste da F3');`);
    pedir(id);
    expect(erroDe(ligarCustom(id))).toMatch(/identidade_propria_recusada/);
    expect(identidades(id)).toBe("email");
    expect(sql(`select count(*) from public.pedidos_de_conexao_de_conta where user_id = '${id}' and usado_em is null;`)).toBe("1");
  });

  it("admin da plataforma SEM outra identidade também é recusado (nem conta nova vira admin por fora)", () => {
    const id = novoUsuario();
    sql(`insert into public.platform_admins (user_id, granted_by, granted_at, scope, mfa_required, reason)
         values ('${id}', '${id}', now(), 'full', false, 'teste da F3');`);
    expect(erroDe(ligarCustom(id))).toMatch(/identidade_propria_recusada/);
  });

  it("admin da plataforma REVOGADO volta a ser pessoa comum", () => {
    const id = novoUsuario();
    sql(`insert into public.platform_admins (user_id, granted_by, granted_at, scope, mfa_required, reason, revoked_at, revoked_by, revoke_reason)
         values ('${id}', '${id}', now(), 'full', false, 'teste da F3', now(), '${id}', 'saiu');`);
    expect(erroDe(ligarCustom(id))).toBeNull();
  });

  it("provedor que NÃO é `custom:` → a trava não interfere (Google, sem pedido)", () => {
    const id = comIdentidadeEmail(novoUsuario());
    expect(
      erroDe(`insert into auth.identities (provider_id, user_id, identity_data, provider)
              values ('g-${id}', '${id}', '{}'::jsonb, 'google');`),
    ).toBeNull();
    expect(identidades(id)).toBe("email,google");
  });

  it("`anon` e `authenticated` não executam nenhuma das duas funções", () => {
    for (const fn of ["fn_guarda_identidade_propria()", "fn_pedidos_de_conexao_limpar()"]) {
      expect(
        sql(`select has_function_privilege('anon', 'public.${fn}', 'execute')
                 || ',' || has_function_privilege('authenticated', 'public.${fn}', 'execute');`),
        fn,
      ).toBe("false,false");
    }
  });
});

describe("F3 D4.2 — a tabela de pedidos: a sessão só grava o PRÓPRIO pedido", () => {
  function comoUsuario(id: string, corpo: string): string {
    return `begin;
      set local role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${id}","role":"authenticated"}', true);
      ${corpo}
      commit;`;
  }

  it("grava o próprio pedido, e ele nasce com validade de 5 min e aberto", () => {
    const id = novoUsuario();
    expect(
      erroDe(comoUsuario(id, `insert into public.pedidos_de_conexao_de_conta (user_id, provider) values ('${id}', 'custom:spy');`)),
    ).toBeNull();
    expect(
      sql(`select (usado_em is null) || ',' || (expira_em - created_at = interval '5 minutes')
             from public.pedidos_de_conexao_de_conta where user_id = '${id}';`),
    ).toBe("true,true");
  });

  it("não grava pedido em nome de OUTRA pessoa", () => {
    const eu = novoUsuario();
    const outro = novoUsuario();
    expect(
      erroDe(comoUsuario(eu, `insert into public.pedidos_de_conexao_de_conta (user_id, provider) values ('${outro}', 'custom:spy');`)),
    ).toMatch(/row-level security/);
  });

  it("não escolhe a validade nem o uso (só `user_id` e `provider` são graváveis)", () => {
    const id = novoUsuario();
    expect(
      erroDe(
        comoUsuario(
          id,
          `insert into public.pedidos_de_conexao_de_conta (user_id, provider, expira_em) values ('${id}', 'custom:spy', now() + interval '1 day');`,
        ),
      ),
    ).toMatch(/permission denied/);
  });

  it("não lê, não altera e não apaga pedidos", () => {
    const id = novoUsuario();
    pedir(id);
    for (const comando of [
      `select count(*) from public.pedidos_de_conexao_de_conta;`,
      `update public.pedidos_de_conexao_de_conta set usado_em = null;`,
      `delete from public.pedidos_de_conexao_de_conta;`,
    ]) {
      expect(erroDe(comoUsuario(id, comando)), comando).toMatch(/permission denied/);
    }
  });

  it("anon não grava pedido", () => {
    const id = novoUsuario();
    expect(
      erroDe(`begin; set local role anon; insert into public.pedidos_de_conexao_de_conta (user_id, provider) values ('${id}', 'custom:spy'); commit;`),
    ).toMatch(/permission denied/);
  });

  it("identificador fora do formato `custom:<2–40 de a-z0-9->` é recusado pelo CHECK", () => {
    const id = novoUsuario();
    expect(erroDe(`insert into public.pedidos_de_conexao_de_conta (user_id, provider) values ('${id}', 'google');`)).toMatch(
      /pedidos_de_conexao_de_conta_provider_check/,
    );
  });

  it("anti-morte: cada pedido novo leva embora os vencidos e usados da mesma pessoa", () => {
    const id = novoUsuario();
    const outro = novoUsuario();
    sql(`insert into public.pedidos_de_conexao_de_conta (user_id, provider, created_at, expira_em)
         values ('${id}', 'custom:spy', now() - interval '10 minutes', now() - interval '5 minutes'),
                ('${outro}', 'custom:spy', now() - interval '10 minutes', now() - interval '5 minutes');`);
    sql(`insert into public.pedidos_de_conexao_de_conta (user_id, provider, usado_em) values ('${id}', 'custom:spy', now());`);
    pedir(id);
    expect(sql(`select count(*) from public.pedidos_de_conexao_de_conta where user_id = '${id}';`)).toBe("1");
    // O vencido de OUTRA pessoa não é tocado.
    expect(sql(`select count(*) from public.pedidos_de_conexao_de_conta where user_id = '${outro}';`)).toBe("1");
  });
});
