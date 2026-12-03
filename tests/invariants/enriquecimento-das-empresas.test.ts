import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

/**
 * MP1 (parte B) — o que o banco garante ao enriquecimento das empresas
 * (migration 9624).
 *
 *   - as três tabelas novas são só do servidor (`authenticated` não lê nem
 *     escreve, nem a própria organização);
 *   - `contatos_extras` é lista, com no máximo 30 itens; `maps_estado` só aceita
 *     os quatro estados da especificação;
 *   - 246: o teto mensal do Google conta num UPDATE só e recusa o seguinte;
 *   - 248: `fn_enriquecimento_marcar` mexe só em `enr:*` e só grava quando muda;
 *     `contact_phones.origem` aceita `enriquecimento`;
 *   - LGPD: anonimizar o titular tira o telefone e o e-mail dele de
 *     `contatos_extras` das empresas da organização, pela cascata real.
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

const TABELAS = ["enriquecimento_config", "enriquecimento_uso", "enriquecimento_instalacao"] as const;

function organizacao(): string {
  const id = randomUUID();
  sql(`insert into public.organizations (id, slug, legal_name, display_name)
       values ('${id}', 'mp1b-${id}', 'Loja MP1', 'Loja MP1');`);
  return id;
}

function membro(org: string, role = "admin"): string {
  const user = randomUUID();
  sql(`insert into auth.users (id, email) values ('${user}', '${user}@exemplo.test');
       insert into public.user_organizations (user_id, organization_id, role, accepted_at)
       values ('${user}', '${org}', '${role}', now());`);
  return user;
}

function contato(org: string, colunas = "", valores = ""): string {
  const id = randomUUID();
  sql(`insert into public.contacts (id, organization_id, name, source${colunas ? ", " + colunas : ""})
       values ('${id}', '${org}', 'Dono da loja', 'manual'${valores ? ", " + valores : ""});`);
  return id;
}

function empresa(org: string, extras = "[]"): string {
  const id = randomUUID();
  sql(`insert into public.companies (id, organization_id, legal_name, contatos_extras)
       values ('${id}', '${org}', 'Padaria Exemplo LTDA', '${extras}'::jsonb);`);
  return id;
}

describe("enriquecimento_*: só o servidor passa", () => {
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
    const org = organizacao();
    const admin = membro(org);
    sql(`insert into public.enriquecimento_config (organization_id, ligado) values ('${org}', false);`);
    const comoMembro = (q: string) =>
      erroDe(`set role authenticated;
              select set_config('request.jwt.claims', '{"sub":"${admin}"}', false);
              ${q}`);
    expect(comoMembro(`select count(*) from public.enriquecimento_config where organization_id = '${org}';`)).toMatch(/permission denied/);
    expect(comoMembro(`update public.enriquecimento_config set ligado = true where organization_id = '${org}';`)).toMatch(/permission denied/);
    expect(comoMembro(`insert into public.enriquecimento_uso (organization_id, mes, sku) values ('${org}', '2026-12-01', 'text_search_pro');`)).toMatch(/permission denied/);
    expect(sql(`select ligado from public.enriquecimento_config where organization_id = '${org}'`)).toBe("f");
  });

  it("as funções novas não são executáveis por anon nem authenticated", () => {
    for (const assinatura of [
      "public.fn_enriquecimento_reservar_uso(uuid, text, integer)",
      "public.fn_enriquecimento_marcar(uuid, uuid, text[], text[])",
      "public.fn_enriquecimento_ao_anonimizar()",
    ]) {
      expect(
        sql(`select bool_or(has_function_privilege(r, '${assinatura}', 'execute')) from unnest(array['anon','authenticated']) r`),
        assinatura,
      ).toBe("f");
    }
    expect(sql(`select has_function_privilege('service_role', 'public.fn_enriquecimento_reservar_uso(uuid, text, integer)', 'execute')`)).toBe("t");
    expect(sql(`select has_function_privilege('service_role', 'public.fn_enriquecimento_marcar(uuid, uuid, text[], text[])', 'execute')`)).toBe("t");
  });

  it("o interruptor nasce desligado e a fila da instalação tem uma linha só", () => {
    const org = organizacao();
    sql(`insert into public.enriquecimento_config (organization_id) values ('${org}');`);
    expect(sql(`select concat_ws('|', ligado, teto_text_search, teto_details) from public.enriquecimento_config where organization_id = '${org}'`)).toBe(
      "f|4500|900",
    );
    expect(sql(`select count(*) from public.enriquecimento_instalacao`)).toBe("1");
    expect(erroDe(`insert into public.enriquecimento_instalacao (id) values (2);`)).toMatch(/enriquecimento_instalacao_uma_linha/);
  });
});

describe("companies: as colunas novas", () => {
  it("contatos_extras é lista de até 30 itens; maps_estado só os quatro estados", () => {
    const org = organizacao();
    const c = empresa(org);
    expect(sql(`select concat_ws('|', contatos_extras::text, enrichment_tentativas, coalesce(maps_estado, '-')) from public.companies where id = '${c}'`)).toBe(
      "[]|0|-",
    );
    expect(erroDe(`update public.companies set contatos_extras = '{"tipo":"email"}'::jsonb where id = '${c}';`)).toMatch(
      /companies_contatos_extras_lista/,
    );
    expect(
      erroDe(`update public.companies set contatos_extras = (select jsonb_agg(jsonb_build_object('tipo','fixo','valor','+55113000'||g)) from generate_series(1, 31) g) where id = '${c}';`),
    ).toMatch(/companies_contatos_extras_lista/);
    sql(`update public.companies set contatos_extras = (select jsonb_agg(jsonb_build_object('tipo','fixo','valor','+55113000'||g)) from generate_series(1, 30) g) where id = '${c}';`);
    expect(erroDe(`update public.companies set maps_estado = 'talvez' where id = '${c}';`)).toMatch(/companies_maps_estado_check/);
    for (const estado of ["ok", "sem_correspondencia", "duplicado", "erro"]) {
      sql(`update public.companies set maps_estado = '${estado}' where id = '${c}';`);
    }
  });

  it("o mesmo place_id não entra em duas empresas da organização (é o que vira `duplicado`)", () => {
    const org = organizacao();
    const a = empresa(org);
    const b = empresa(org);
    sql(`update public.companies set place_id = 'ChIJ-exemplo' where id = '${a}';`);
    expect(sql(`select count(*) from pg_indexes where indexname = 'companies_org_place_id_uidx'`)).toBe("1");
    expect(erroDe(`update public.companies set place_id = 'ChIJ-exemplo' where id = '${b}';`)).toMatch(/duplicate key|23505/);
  });

  it("contact_phones aceita a origem `enriquecimento`", () => {
    const org = organizacao();
    const c = contato(org);
    sql(`insert into public.contact_phones (organization_id, contact_id, phone_number, tipo, whatsapp, rotulo, origem)
         values ('${org}', '${c}', '+5511987650001', 'celular', 'sim', 'WhatsApp do site', 'enriquecimento');`);
    expect(sql(`select origem from public.contact_phones where contact_id = '${c}'`)).toBe("enriquecimento");
    expect(
      erroDe(`insert into public.contact_phones (organization_id, contact_id, phone_number, origem) values ('${org}', '${c}', '+5511987650002', 'robo');`),
    ).toMatch(/contact_phones_origem_check/);
  });
});

describe("teto mensal do Google (246)", () => {
  it("reserva até o teto, recusa o seguinte sem contar, e teto zero nunca reserva", () => {
    const org = organizacao();
    const respostas = sql(
      `select public.fn_enriquecimento_reservar_uso('${org}', 'text_search_pro', 3) from generate_series(1, 5);`,
    ).split("\n");
    expect(respostas).toEqual(["t", "t", "t", "f", "f"]);
    expect(sql(`select quantidade from public.enriquecimento_uso where organization_id = '${org}' and sku = 'text_search_pro'`)).toBe("3");
    // O outro SKU tem o próprio contador.
    expect(sql(`select public.fn_enriquecimento_reservar_uso('${org}', 'place_details_enterprise', 1)`)).toBe("t");
    expect(sql(`select public.fn_enriquecimento_reservar_uso('${org}', 'place_details_enterprise', 1)`)).toBe("f");
    expect(sql(`select public.fn_enriquecimento_reservar_uso('${organizacao()}', 'text_search_pro', 0)`)).toBe("f");
    // O mês é o de São Paulo.
    expect(
      sql(`select mes = (date_trunc('month', now() at time zone 'America/Sao_Paulo'))::date from public.enriquecimento_uso where organization_id = '${org}' limit 1`),
    ).toBe("t");
    expect(erroDe(`select public.fn_enriquecimento_reservar_uso('${org}', 'nearby', 10);`)).toMatch(/enriquecimento_uso_sku/);
  });
});

describe("fn_enriquecimento_marcar (248)", () => {
  it("acrescenta e tira só enr:*, preserva a ordem das outras e só grava quando muda", () => {
    const org = organizacao();
    const c = contato(org, "tags", "'{vip,enr:no-maps,cliente}'::text[]");
    expect(
      sql(`select public.fn_enriquecimento_marcar('${org}', '${c}', array['enr:com-site','enr:fone-empresa','intrusa'], array['enr:no-maps','vip'])`),
    ).toBe("t");
    expect(sql(`select array_to_string(tags, ',') from public.contacts where id = '${c}'`)).toBe("vip,cliente,enr:com-site,enr:fone-empresa");
    const antes = sql(`select updated_at from public.contacts where id = '${c}'`);
    expect(sql(`select public.fn_enriquecimento_marcar('${org}', '${c}', array['enr:com-site'], array['enr:no-maps'])`)).toBe("f");
    expect(sql(`select updated_at from public.contacts where id = '${c}'`)).toBe(antes);
  });

  it("outra organização, ficha anonimizada e ficha mesclada não são tocadas", () => {
    const org = organizacao();
    const c = contato(org, "tags", "'{cliente}'::text[]");
    expect(sql(`select public.fn_enriquecimento_marcar('${organizacao()}', '${c}', array['enr:com-site'], null)`)).toBe("f");
    const anon = contato(org, "is_anonymized, anonymized_at", "true, now()");
    expect(sql(`select public.fn_enriquecimento_marcar('${org}', '${anon}', array['enr:com-site'], null)`)).toBe("f");
    const fundida = contato(org, "is_merged_into", `'${c}'`);
    expect(sql(`select public.fn_enriquecimento_marcar('${org}', '${fundida}', array['enr:com-site'], null)`)).toBe("f");
    expect(sql(`select array_to_string(tags, ',') from public.contacts where id = '${c}'`)).toBe("cliente");
  });
});

describe("LGPD: o titular anonimizado sai de contatos_extras", () => {
  it("pela cascata real: telefone principal, extra e e-mail saem; o resto fica; outra organização não é tocada", () => {
    const org = organizacao();
    const c = contato(org, "phone_number, email", "'+5511987654321', 'Dono@Padaria.com.br'");
    sql(`insert into public.contact_phones (organization_id, contact_id, phone_number, origem)
         values ('${org}', '${c}', '+5511333344445', 'enriquecimento');`);
    const extras = JSON.stringify([
      { tipo: "whatsapp", valor: "+5511987654321", origem: "site", encontrado_em: "2026-12-01T00:00:00Z" },
      { tipo: "fixo", valor: "+5511333344445", origem: "maps", encontrado_em: "2026-12-01T00:00:00Z" },
      { tipo: "email", valor: "dono@padaria.com.br", origem: "site", encontrado_em: "2026-12-01T00:00:00Z" },
      { tipo: "email", valor: "contato@padaria.com.br", origem: "site", encontrado_em: "2026-12-01T00:00:00Z" },
      { tipo: "site", valor: "https://padaria.com.br", origem: "maps", encontrado_em: "2026-12-01T00:00:00Z" },
    ]);
    const daqui = empresa(org, extras);
    const outraOrg = organizacao();
    const dali = empresa(outraOrg, extras);

    sql(`select public.fn_lgpd_cascade_redact_contact('${org}', '${c}', gen_random_uuid());`);

    expect(sql(`select string_agg(e->>'valor', ',' order by o) from public.companies, jsonb_array_elements(contatos_extras) with ordinality x(e, o) where id = '${daqui}'`)).toBe(
      "contato@padaria.com.br,https://padaria.com.br",
    );
    expect(sql(`select jsonb_array_length(contatos_extras) from public.companies where id = '${dali}'`)).toBe("5");
  });
});
