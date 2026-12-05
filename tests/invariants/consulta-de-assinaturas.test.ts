import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { emailDoAdminDaEmpresa } from "@/lib/cobranca/emails";

/**
 * F4 §5.3 — o que o banco entrega à consulta de assinaturas (migration 9502).
 *
 * Critério 220 da especificação F4, a parte que é do banco:
 *   - "desde" traz a empresa quando muda a assinatura, a suspensão, entra um
 *     admin e nasce a identidade do provedor; e NÃO traz empresa sem dono com
 *     identidade;
 *   - a conferência devolve `apagada` para id inexistente e `isenta` para empresa
 *     sem linha; `lido_em` em todo retrato, inclusive o `apagada`;
 *   - paginação estável pelo par (atualizado_em, id);
 *   - o preenchimento das linhas antigas só toca `provedor = 'asaas'`;
 *   - `fn_dono_da_empresa_para_consulta` escolhe o mesmo dono que
 *     `emailDoAdminDaEmpresa` em 5 cenários;
 *   - `anon` e `authenticated` não executam as funções.
 *
 * Identidade `custom:*` entra por INSERT direto, como o GoTrue faz. A trava da F3
 * (migration 9510) aceita porque o usuário de teste não tem outra identidade.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode esta suíte via `pnpm test:db` (scripts/test-db.sh)");
}
const containerName: string = container;
const PROVEDOR = "custom:pacote";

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

function json<T>(query: string): T {
  const saida = sql(query);
  return JSON.parse(saida === "" ? "null" : saida) as T;
}

function usuario(email: string | null = null): string {
  const id = randomUUID();
  sql(`insert into auth.users (id, email) values ('${id}', ${email === null ? `'${id}@exemplo.test'` : email === "" ? "null" : `'${email}'`});`);
  return id;
}

function empresa(nome = "Empresa"): string {
  const id = randomUUID();
  sql(`insert into public.organizations (id, slug, legal_name, display_name)
       values ('${id}', 'f4-${id}', '${nome}', '${nome}');`);
  return id;
}

function membro(org: string, user: string, extra: { role?: string; provisorio?: boolean; quando?: string; revogado?: boolean } = {}): void {
  sql(`insert into public.user_organizations (user_id, organization_id, role, accepted_at, provisional_until_handover, created_at, revoked_at)
       values ('${user}', '${org}', '${extra.role ?? "admin"}', now(), ${extra.provisorio === true},
               ${extra.quando ? `'${extra.quando}'` : "now()"}, ${extra.revogado ? "now()" : "null"});`);
}

function identidade(user: string, provedor = PROVEDOR): string {
  const sujeito = `sujeito-${user}`;
  sql(`insert into auth.identities (provider_id, user_id, identity_data, provider)
       values ('${sujeito}', '${user}', '{"sub":"${sujeito}"}'::jsonb, '${provedor}');`);
  return sujeito;
}

function adminDaPlataforma(user: string, revogado = false): void {
  sql(`insert into public.platform_admins (user_id, granted_by, reason, revoked_at)
       values ('${user}', '${user}', 'teste F4', ${revogado ? "now()" : "null"});`);
}

function plano(): string {
  // CTE: um `insert ... returning` solto faz o psql imprimir também o "INSERT 0 1".
  return sql(`with novo as (insert into public.cobranca_planos (nome, preco_cents, intervalo) values ('Essencial', 9700, 'mes') returning id) select id from novo;`);
}

function assinatura(org: string, planoId: string, jaPagou = false): void {
  sql(`insert into public.cobranca_assinaturas (organization_id, plano_id, estado, trial_ate, pago_pela_primeira_vez_em)
       values ('${org}', '${planoId}', 'trial', now() + interval '14 days', ${jaPagou ? "now()" : "null"});`);
}

/** Uma empresa com dono que tem a identidade do provedor. */
function empresaComDono(nome = "Empresa"): { org: string; dono: string; sujeito: string } {
  const org = empresa(nome);
  const dono = usuario();
  membro(org, dono);
  return { org, dono, sujeito: identidade(dono) };
}

interface Linha {
  organization_id: string;
  apagada: boolean;
  nome: string | null;
  lido_em: string;
  atualizado_em: string | null;
  sujeito: string | null;
  isenta: boolean | null;
  plano_id: string | null;
  estado: string | null;
  trial_ate: string | null;
  ja_pagou: boolean | null;
  suspensa: boolean | null;
  tipo_de_suspensao: string | null;
}

function desde(quando: string | null, limite = 200, cursor: { em: string; id: string } | null = null): Linha[] {
  const d = quando === null ? "null" : `'${quando}'::timestamptz`;
  const em = cursor === null ? "null" : `'${cursor.em}'::timestamptz`;
  const id = cursor === null ? "null" : `'${cursor.id}'::uuid`;
  return (
    json<Linha[] | null>(`select json_agg(r) from public.fn_parceiro_assinaturas_desde('${PROVEDOR}', ${d}, ${em}, ${id}, ${limite}, null) r;`) ?? []
  );
}

function conferir(ids: string[]): Linha[] {
  const lista = ids.map((i) => `'${i}'::uuid`).join(", ");
  return json<Linha[] | null>(`select json_agg(r) from public.fn_parceiro_assinaturas_desde('${PROVEDOR}', null, null, null, 200, array[${lista}]) r;`) ?? [];
}

const agora = () => sql("select clock_timestamp();");
const ids = (linhas: Linha[]) => linhas.map((l) => l.organization_id);

describe("F4 — o que mudou desde", () => {
  it("muda a assinatura → a empresa volta no desde", () => {
    const { org } = empresaComDono();
    assinatura(org, plano());
    const t = agora();
    expect(ids(desde(t))).not.toContain(org);
    sql(`update public.cobranca_assinaturas set estado = 'em_atraso' where organization_id = '${org}';`);
    const linha = desde(t).find((l) => l.organization_id === org);
    expect(linha).toMatchObject({ estado: "em_atraso", isenta: false, apagada: false });
  });

  it("muda a suspensão → volta, com o tipo", () => {
    const { org } = empresaComDono();
    const t = agora();
    sql(`update public.organizations set status = 'suspended', suspended_kind = 'cobranca', suspended_at = now() where id = '${org}';`);
    expect(desde(t).find((l) => l.organization_id === org)).toMatchObject({ suspensa: true, tipo_de_suspensao: "cobranca" });
  });

  it("entra um admin → volta", () => {
    const { org } = empresaComDono();
    const t = agora();
    membro(org, usuario());
    expect(ids(desde(t))).toContain(org);
  });

  it("nasce a identidade do provedor no dono → volta, agora com sujeito", () => {
    const org = empresa();
    const dono = usuario();
    membro(org, dono);
    const t = agora();
    expect(ids(desde(null))).not.toContain(org);
    const sujeito = identidade(dono);
    expect(desde(t).find((l) => l.organization_id === org)?.sujeito).toBe(sujeito);
  });

  it("empresa sem dono com identidade do provedor NÃO sai no desde (só na conferência, com sujeito nulo)", () => {
    const org = empresa();
    const dono = usuario();
    membro(org, dono);
    identidade(dono, "custom:outro-sistema");
    expect(ids(desde(null))).not.toContain(org);
    expect(conferir([org])[0]).toMatchObject({ organization_id: org, sujeito: null, apagada: false });
  });

  it("paginação estável: páginas de 2 pelo par (atualizado_em, id) cobrem tudo, sem repetir", () => {
    const t = agora();
    const criadas = Array.from({ length: 5 }, (_, i) => empresaComDono(`Página ${i}`).org);
    const vistas: string[] = [];
    let cursor: { em: string; id: string } | null = null;
    for (let volta = 0; volta < 10; volta += 1) {
      const pagina: Linha[] = cursor === null ? desde(t, 2) : desde(null, 2, cursor);
      if (pagina.length === 0) break;
      vistas.push(...ids(pagina));
      const ultima: Linha = pagina[pagina.length - 1]!;
      cursor = { em: ultima.atualizado_em!, id: ultima.organization_id };
    }
    expect(new Set(vistas).size).toBe(vistas.length);
    expect(vistas.filter((v) => criadas.includes(v)).sort()).toEqual([...criadas].sort());
    const todas = ids(desde(t)).filter((v) => criadas.includes(v));
    expect(vistas.filter((v) => criadas.includes(v))).toEqual(todas);
  });
});

describe("F4 — conferência por id", () => {
  it("id inexistente → apagada, com lido_em", () => {
    const fantasma = randomUUID();
    const [linha] = conferir([fantasma]);
    expect(linha).toMatchObject({ organization_id: fantasma, apagada: true });
    expect(Date.parse(linha!.lido_em)).not.toBeNaN();
  });

  it("empresa sem linha de assinatura → isenta; com linha, ja_pagou pela coluna", () => {
    const { org: isenta } = empresaComDono();
    const { org: paga } = empresaComDono();
    assinatura(paga, plano(), true);
    const linhas = conferir([isenta, paga]);
    expect(linhas.find((l) => l.organization_id === isenta)).toMatchObject({ isenta: true, apagada: false });
    expect(linhas.find((l) => l.organization_id === paga)).toMatchObject({ isenta: false, ja_pagou: true });
    for (const l of linhas) expect(Date.parse(l.lido_em)).not.toBeNaN();
  });

  it("o retrato não tem coluna de e-mail, documento nem preço", () => {
    const colunas = sql(`select string_agg(a, ',') from (
      select unnest(proargnames) a from pg_proc where proname = 'fn_parceiro_assinaturas_desde') x;`);
    expect(colunas).not.toMatch(/email|cnpj|cpf|documento|preco|price/i);
  });

  it("mais de 200 ids → recusa", () => {
    const muitos = Array.from({ length: 201 }, () => `'${randomUUID()}'::uuid`).join(", ");
    expect(erroDe(`select count(*) from public.fn_parceiro_assinaturas_desde('${PROVEDOR}', null, null, null, 200, array[${muitos}]);`)).toMatch(/ids_demais/);
  });
});

describe("F4 — o preenchimento das linhas antigas", () => {
  it("só toca provedor = 'asaas' com proximo_vencimento (Stripe e sem vencimento ficam nulos)", () => {
    const planoId = plano();
    const [asaas, stripe, semVencimento] = [empresa(), empresa(), empresa()];
    const migration = execFileSync("bash", ["-c", "cat supabase/migrations/*_9502_consulta_de_assinaturas_por_outro_sistema.sql"], {
      encoding: "utf8",
    });
    const bloco = migration.slice(migration.indexOf("do $pago_primeira_vez$"), migration.indexOf("end $pago_primeira_vez$;") + "end $pago_primeira_vez$;".length);
    // Numa transação desfeita no fim: a coluna sai, as linhas "antigas" entram, o
    // bloco da migration roda de novo e mede-se o que ele preencheu.
    const saida = sql(`
      begin;
      alter table public.cobranca_assinaturas drop column pago_pela_primeira_vez_em;
      insert into public.cobranca_assinaturas (organization_id, plano_id, estado, provedor, provedor_cliente_id, proximo_vencimento)
      values ('${asaas}', '${planoId}', 'ativa', 'asaas', 'cus_${asaas}', now() + interval '20 days'),
             ('${stripe}', '${planoId}', 'trial', 'stripe', 'cus_${stripe}', now() + interval '20 days'),
             ('${semVencimento}', '${planoId}', 'trial', 'asaas', 'cus_${semVencimento}', null);
      ${bloco}
      select string_agg(organization_id::text || '=' || (pago_pela_primeira_vez_em is not null)::text, ',')
        from public.cobranca_assinaturas where organization_id in ('${asaas}', '${stripe}', '${semVencimento}');
      rollback;`);
    expect(saida).toContain(`${asaas}=true`);
    expect(saida).toContain(`${stripe}=false`);
    expect(saida).toContain(`${semVencimento}=false`);
  });

  it("com a coluna já existindo, o bloco não preenche de novo (o zero da publicação fica)", () => {
    const planoId = plano();
    const org = empresa();
    sql(`insert into public.cobranca_assinaturas (organization_id, plano_id, estado, provedor, provedor_cliente_id, proximo_vencimento)
         values ('${org}', '${planoId}', 'ativa', 'asaas', 'cus_${org}', now() + interval '20 days');`);
    sql(execFileSync("bash", ["-c", "cat supabase/migrations/*_9502_consulta_de_assinaturas_por_outro_sistema.sql"], { encoding: "utf8" }));
    expect(sql(`select pago_pela_primeira_vez_em is null from public.cobranca_assinaturas where organization_id = '${org}';`)).toBe("t");
  });
});

/**
 * Um cliente mínimo, só com o que `emailDoAdminDaEmpresa` chama, que responde
 * pelo MESMO banco. Assim a função de verdade escolhe pela régua dela, e o SQL
 * pela dele, sobre as mesmas linhas.
 */
function clienteDoBanco(): SupabaseClient {
  type Filtro = { col: string; op: "eq" | "is"; val: unknown };
  const lit = (v: unknown) => (v === null ? "null" : typeof v === "boolean" ? String(v) : `'${String(v)}'`);
  const consulta = (tabela: string) => {
    let colunas = "*";
    const filtros: Filtro[] = [];
    let ordem: string | null = null;
    const executar = () => {
      const onde = filtros.map((f) => (f.op === "is" ? `${f.col} is ${lit(f.val)}` : `${f.col} = ${lit(f.val)}`)).join(" and ");
      const q = `select coalesce(json_agg(t), '[]'::json) from (select ${colunas} from public.${tabela}${onde ? ` where ${onde}` : ""}${ordem ? ` order by ${ordem}` : ""}) t;`;
      return { data: json<unknown[]>(q), error: null };
    };
    const b = {
      select(c: string) {
        colunas = c;
        return b;
      },
      eq(col: string, val: unknown) {
        filtros.push({ col, op: "eq", val });
        return b;
      },
      is(col: string, val: unknown) {
        filtros.push({ col, op: "is", val });
        return b;
      },
      order(col: string) {
        ordem = col;
        return b;
      },
      then<R>(ok: (v: { data: unknown[]; error: null }) => R) {
        return Promise.resolve(executar()).then(ok);
      },
    };
    return b;
  };
  return {
    from: consulta,
    auth: {
      admin: {
        async getUserById(id: string) {
          const email = sql(`select coalesce(email, '') from auth.users where id = '${id}';`);
          return { data: { user: { id, email: email === "" ? null : email } }, error: null };
        },
      },
    },
  } as unknown as SupabaseClient;
}

async function oMesmoDono(org: string): Promise<void> {
  const pelaFuncaoSql = sql(`select coalesce(public.fn_dono_da_empresa_para_consulta('${org}')::text, '');`);
  const emailSql = pelaFuncaoSql === "" ? null : sql(`select email from auth.users where id = '${pelaFuncaoSql}';`);
  expect(emailSql).toBe(await emailDoAdminDaEmpresa(clienteDoBanco(), org));
}

describe("F4 — fn_dono_da_empresa_para_consulta = emailDoAdminDaEmpresa", () => {
  const antes = (dias: number) => sql(`select (now() - interval '${dias} days')::text;`);

  it("1. um admin só → ele", async () => {
    const org = empresa();
    membro(org, usuario());
    await oMesmoDono(org);
  });

  it("2. o mais antigo é admin da plataforma → o seguinte", async () => {
    const org = empresa();
    const plataforma = usuario();
    adminDaPlataforma(plataforma);
    membro(org, plataforma, { quando: antes(3) });
    membro(org, usuario(), { quando: antes(1) });
    await oMesmoDono(org);
    expect(sql(`select public.fn_dono_da_empresa_para_consulta('${org}') <> '${plataforma}';`)).toBe("t");
  });

  it("3. o mais antigo é vínculo provisório → o seguinte", async () => {
    const org = empresa();
    membro(org, usuario(), { quando: antes(3), provisorio: true });
    membro(org, usuario(), { quando: antes(1) });
    await oMesmoDono(org);
  });

  it("4. o mais antigo foi revogado, e o outro não é admin → nenhum", async () => {
    const org = empresa();
    membro(org, usuario(), { quando: antes(3), revogado: true });
    membro(org, usuario(), { quando: antes(1), role: "manager" });
    await oMesmoDono(org);
    expect(sql(`select public.fn_dono_da_empresa_para_consulta('${org}') is null;`)).toBe("t");
  });

  it("5. admin da plataforma REVOGADO conta como admin comum, e quem não tem e-mail é pulado", async () => {
    const org = empresa();
    const semEmail = usuario("");
    const exPlataforma = usuario();
    adminDaPlataforma(exPlataforma, true);
    membro(org, semEmail, { quando: antes(5) });
    membro(org, exPlataforma, { quando: antes(3) });
    membro(org, usuario(), { quando: antes(1) });
    await oMesmoDono(org);
    expect(sql(`select public.fn_dono_da_empresa_para_consulta('${org}') = '${exPlataforma}';`)).toBe("t");
  });
});

describe("F4 — quem executa as funções", () => {
  for (const papel of ["anon", "authenticated"]) {
    it(`${papel} não executa nenhuma das duas`, () => {
      expect(sql(`select has_function_privilege('${papel}', 'public.fn_dono_da_empresa_para_consulta(uuid)', 'execute');`)).toBe("f");
      expect(
        sql(`select has_function_privilege('${papel}', 'public.fn_parceiro_assinaturas_desde(text, timestamptz, timestamptz, uuid, integer, uuid[])', 'execute');`),
      ).toBe("f");
    });
  }

  it("service_role executa as duas, e as duas são security definer com search_path vazio", () => {
    expect(sql(`select has_function_privilege('service_role', 'public.fn_parceiro_assinaturas_desde(text, timestamptz, timestamptz, uuid, integer, uuid[])', 'execute');`)).toBe("t");
    expect(sql(`select has_function_privilege('service_role', 'public.fn_dono_da_empresa_para_consulta(uuid)', 'execute');`)).toBe("t");
    expect(
      sql(`select string_agg(proname || ':' || prosecdef || ':' || array_to_string(proconfig, ';'), ',' order by proname)
             from pg_proc where proname in ('fn_parceiro_assinaturas_desde', 'fn_dono_da_empresa_para_consulta');`),
    ).toBe("fn_dono_da_empresa_para_consulta:true:search_path=\"\",fn_parceiro_assinaturas_desde:true:search_path=\"\"");
  });
});
