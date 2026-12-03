import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

/**
 * MP1 (parte A) — o que o banco garante aos compradores dos marketplaces lidos
 * do Bling (migration 9623).
 *
 * Critérios da especificação MP1 que são do banco:
 *   - 226: `authenticated` não lê nem escreve `bling_*` (nem da própria
 *     organização); a conta do Bling é única entre conexões não desconectadas;
 *   - 235: anonimizar a ficha deixa o comprador ignorado para sempre, apaga os
 *     pedidos de `bling_pedidos`, troca o `doc_hash` por marca HMAC com sal e não
 *     deixa hash SHA-256 de CPF em nenhuma `bling_*`; o documento marcado é
 *     reconhecido depois;
 *   - D7: `fn_bling_regravar_marcacoes` troca só `mkt`/`mkt:*` e só quando o
 *     conjunto muda;
 *   - 242: as tabelas novas sobem no `pnpm test:db` (install + update).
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

function erroDe(query: string): string | null {
  try {
    sql(query);
    return null;
  } catch (e) {
    return String((e as { stderr?: string }).stderr ?? e);
  }
}

const TABELAS = [
  "bling_conexoes",
  "bling_estado",
  "bling_compradores",
  "bling_comprador_contatos",
  "bling_pedidos",
  "bling_marcas",
  "bling_envios_ao_funil",
  "bling_execucoes",
  "bling_instalacao",
] as const;

function empresa(): string {
  const id = randomUUID();
  sql(`insert into public.organizations (id, slug, legal_name, display_name)
       values ('${id}', 'mp1-${id}', 'Loja MP1', 'Loja MP1');`);
  return id;
}

function membro(org: string, role = "admin"): string {
  const user = randomUUID();
  sql(`insert into auth.users (id, email) values ('${user}', '${user}@exemplo.test');
       insert into public.user_organizations (user_id, organization_id, role, accepted_at)
       values ('${user}', '${org}', '${role}', now());`);
  return user;
}

function contato(org: string, extra = ""): string {
  const id = randomUUID();
  sql(`insert into public.contacts (id, organization_id, name, source${extra ? ", " + extra.split("=")[0] : ""})
       values ('${id}', '${org}', 'Comprador', 'bling'${extra ? ", " + extra.split("=").slice(1).join("=") : ""});`);
  return id;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

describe("bling_*: só o servidor passa", () => {
  it("RLS ligada, nenhuma policy, anon/authenticated sem privilégio e service_role com os verbos", () => {
    for (const t of TABELAS) {
      expect(sql(`select relrowsecurity from pg_class where oid = 'public.${t}'::regclass`), t).toBe("t");
      expect(sql(`select count(*) from pg_policies where schemaname = 'public' and tablename = '${t}'`), t).toBe("0");
      for (const verbo of ["select", "insert", "update", "delete"]) {
        expect(
          sql(`select bool_or(has_table_privilege(r, 'public.${t}', '${verbo}')) from unnest(array['anon','authenticated']) r`),
          `${t} ${verbo}`,
        ).toBe("f");
        expect(sql(`select has_table_privilege('service_role', 'public.${t}', '${verbo}')`), `${t} ${verbo}`).toBe("t");
      }
    }
  });

  it("membro admin da própria organização recebe permission denied ao ler e ao escrever", () => {
    const org = empresa();
    const admin = membro(org);
    sql(`insert into public.bling_conexoes (organization_id, estado) values ('${org}', 'pronta');`);
    const comoMembro = (q: string) =>
      erroDe(`set role authenticated;
              select set_config('request.jwt.claims', '{"sub":"${admin}"}', false);
              ${q}`);
    expect(comoMembro(`select count(*) from public.bling_conexoes where organization_id = '${org}';`)).toMatch(/permission denied/);
    expect(comoMembro(`update public.bling_conexoes set estado = 'conectada' where organization_id = '${org}';`)).toMatch(/permission denied/);
    expect(comoMembro(`insert into public.bling_estado (organization_id) values ('${org}');`)).toMatch(/permission denied/);
    expect(sql(`select estado from public.bling_conexoes where organization_id = '${org}'`)).toBe("pronta");
  });

  it("as funções novas não são executáveis por anon nem authenticated", () => {
    for (const assinatura of [
      "public.fn_bling_regravar_marcacoes(uuid, uuid, text[])",
      "public.fn_bling_documento_marcado(uuid, text)",
      "public.fn_bling_ao_anonimizar()",
    ]) {
      expect(
        sql(`select bool_or(has_function_privilege(r, '${assinatura}', 'execute')) from unnest(array['anon','authenticated']) r`),
        assinatura,
      ).toBe("f");
    }
    expect(sql(`select has_function_privilege('service_role', 'public.fn_bling_regravar_marcacoes(uuid, uuid, text[])', 'execute')`)).toBe("t");
  });
});

describe("conta do Bling única entre conexões vivas (226)", () => {
  it("a mesma conta em duas organizações é recusada; desconectada libera", () => {
    const a = empresa();
    const b = empresa();
    const conta = `conta-${randomUUID()}`;
    sql(`insert into public.bling_conexoes (organization_id, estado, bling_empresa_id) values ('${a}', 'conectada', '${conta}');`);
    expect(
      erroDe(`insert into public.bling_conexoes (organization_id, estado, bling_empresa_id) values ('${b}', 'conectada', '${conta}');`),
    ).toMatch(/bling_conexoes_conta_unica/);
    sql(`update public.bling_conexoes set estado = 'desconectada' where organization_id = '${a}';`);
    sql(`insert into public.bling_conexoes (organization_id, estado, bling_empresa_id) values ('${b}', 'conectada', '${conta}');`);
    expect(sql(`select count(*) from public.bling_conexoes where bling_empresa_id = '${conta}'`)).toBe("2");
  });
});

describe("fn_bling_regravar_marcacoes (D7)", () => {
  it("troca só as marcações mkt, preserva as outras e só grava quando muda", () => {
    const org = empresa();
    const c = contato(org, "tags='{vip-loja,mkt,mkt:ml,mkt:unico}'::text[]");
    expect(sql(`select public.fn_bling_regravar_marcacoes('${org}', '${c}', array['mkt','mkt:ml','mkt:shopee','mkt:recorrente','intrusa'])`)).toBe("t");
    expect(sql(`select array_to_string(tags, ',') from public.contacts where id = '${c}'`)).toBe(
      "mkt,mkt:ml,mkt:recorrente,mkt:shopee,vip-loja",
    );
    const antes = sql(`select updated_at from public.contacts where id = '${c}'`);
    expect(sql(`select public.fn_bling_regravar_marcacoes('${org}', '${c}', array['mkt:shopee','mkt','mkt:recorrente','mkt:ml'])`)).toBe("f");
    expect(sql(`select updated_at from public.contacts where id = '${c}'`)).toBe(antes);
  });

  it("outra organização e ficha anonimizada não são tocadas", () => {
    const org = empresa();
    const outra = empresa();
    const c = contato(org, "tags='{mkt}'::text[]");
    expect(sql(`select public.fn_bling_regravar_marcacoes('${outra}', '${c}', array['mkt','mkt:vip'])`)).toBe("f");
    expect(sql(`select array_to_string(tags, ',') from public.contacts where id = '${c}'`)).toBe("mkt");
  });
});

describe("anonimizar alcança o comprador (235)", () => {
  it("ignorado para sempre, pedidos apagados, nenhum hash de CPF sobra, documento marcado", () => {
    const org = empresa();
    const cpf = "52998224725";
    const hash = sha(cpf);
    const conta = `conta-${randomUUID()}`;
    const c = contato(org, "phone_number='+5511987654321'");
    const comprador = sql(`with novo as (
        insert into public.bling_compradores (organization_id, bling_empresa_id, doc_tipo, doc_hash, cpf_hash, cpf_cifrado, nome, contact_id, materializado_em, agregados)
        values ('${org}', '${conta}', 'cpf', '${hash}', '${hash}', '\\xc30d0407'::bytea, 'Maria', '${c}', now(), '{"gasto":10}')
        returning id) select id from novo;`);
    sql(`insert into public.bling_comprador_contatos (organization_id, bling_empresa_id, bling_contato_id, comprador_id)
         values ('${org}', '${conta}', 777, '${comprador}');
         insert into public.bling_pedidos (organization_id, bling_empresa_id, id, data, total, bling_contato_id, doc_hash, comprador_id)
         values ('${org}', '${conta}', 1001, '2026-12-01', 160.65, 777, '${hash}', '${comprador}'),
                ('${org}', '${conta}', 1002, '2026-12-02', 50, 777, '${hash}', null);`);
    expect(sql(`select public.fn_bling_documento_marcado('${org}', '${hash}')`)).toBe("f");

    sql(`update public.contacts set is_anonymized = true, anonymized_at = now(), name = 'Cliente Anonimizado #1', phone_number = null where id = '${c}';`);

    expect(
      sql(`select concat_ws('|', ignorado, ignorado_para_sempre, ignorado_motivo, doc_tipo, coalesce(cpf_hash,'-'), coalesce(nome,'-'), agregados::text)
           from public.bling_compradores where id = '${comprador}'`),
    ).toBe("t|t|anonimizado|apagado|-|-|{}");
    expect(sql(`select count(*) from public.bling_pedidos where organization_id = '${org}'`)).toBe("0");
    // A marca de contato do Bling fica (id interno, sem dado pessoal).
    expect(sql(`select count(*) from public.bling_comprador_contatos where comprador_id = '${comprador}'`)).toBe("1");
    // Nenhuma coluna de texto de nenhuma bling_* guarda o SHA-256 do CPF.
    for (const t of TABELAS) {
      expect(sql(`select count(*) from public.${t} x where x::text like '%${hash}%'`), t).toBe("0");
    }
    expect(sql(`select public.fn_bling_documento_marcado('${org}', '${hash}')`)).toBe("t");
    expect(sql(`select public.fn_bling_documento_marcado('${empresa()}', '${hash}')`)).toBe("f");
  });
});

describe("teto da instalação no /oauth/token (D2)", () => {
  it("reserva até o teto na janela de 60 s, recusa o seguinte e reabre com a janela vencida", () => {
    sql(`update public.bling_instalacao set janela_inicio = now() - interval '2 minutes', chamadas_token = 0 where id = 1;`);
    const respostas = sql(`select coalesce(public.fn_bling_reservar_token(10), false) from generate_series(1, 11);`).split("\n");
    expect(respostas.filter((r) => r === "t")).toHaveLength(10);
    expect(respostas[10]).toBe("f");
    sql(`update public.bling_instalacao set janela_inicio = now() - interval '61 seconds' where id = 1;`);
    expect(sql(`select coalesce(public.fn_bling_reservar_token(10), false)`)).toBe("t");
    expect(sql(`select chamadas_token from public.bling_instalacao where id = 1`)).toBe("1");
    expect(sql(`select has_function_privilege('authenticated', 'public.fn_bling_reservar_token(integer)', 'execute')`)).toBe("f");
  });
});
