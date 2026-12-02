-- manifest: **Consulta de assinaturas por outro sistema (F4 §5.3).** `cobranca_assinaturas.pago_pela_primeira_vez_em` guarda o primeiro "já pagou" que a releitura do provedor viu (`sincronizar`; zerada só na publicação teste→produção, e some com a linha na isenção) — antes ele só existia na leitura do provedor. O preenchimento das linhas antigas roda UMA vez, quando a coluna nasce, e só onde `provedor = 'asaas'` com `proximo_vencimento` (no Asaas esse campo só nasce de cobrança paga; na Stripe ele é o fim do teste). `fn_dono_da_empresa_para_consulta(org)` devolve o `user_id` do admin ativo mais antigo, sem admin da plataforma, sem vínculo provisório e com e-mail — a mesma regra de `emailDoAdminDaEmpresa` (`lib/cobranca/emails.ts`). `fn_parceiro_assinaturas_desde(...)` monta o retrato que `GET /api/v1/parceiro/assinaturas` e `POST .../conferir` entregam: "o que mudou desde" (maior entre `cobranca_assinaturas.updated_at`, `organizations.updated_at`, `user_organizations.updated_at` e o `created_at` da identidade do provedor de um admin; só empresas cujo dono tem essa identidade; ordem e cursor por (atualizado_em, id)) ou a conferência por ids (id que não existe sai `apagada`). As duas são `security definer` com `search_path` vazio (o PostgREST não junta `auth.identities`), sem HTTP; `revoke` de public, anon e authenticated e `grant` só ao service_role. Nenhuma tabela nova, nenhum gatilho novo. Gate: `tests/invariants/consulta-de-assinaturas.test.ts`.

-- =====================================================================
-- F4 §5.3 — "Consulta de assinaturas por outro sistema".
--
-- Um sistema parceiro (o que vende o pacote junto com este CRM) pergunta, com a
-- chave da instalação, como está a cobrança de cada empresa. Esta migration só
-- dá ao banco o que a rota precisa ler; a chave, a rota e a tela moram no código.
-- =====================================================================

-- ── 1. "Já pagou alguma vez" passa a ser gravado ─────────────────────────
-- Só a presença é contrato (`ja_pagou = pago_pela_primeira_vez_em is not null`).
-- Nas linhas antigas a data é aproximada: o início do período pago, quando a
-- linha o tem; senão a última releitura; senão a última escrita.
do $pago_primeira_vez$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public'
       and table_name = 'cobranca_assinaturas'
       and column_name = 'pago_pela_primeira_vez_em'
  ) then
    alter table public.cobranca_assinaturas add column pago_pela_primeira_vez_em timestamptz;
    -- Uma vez só, aqui dentro: rodar de novo a cada atualização poderia
    -- devolver o "já pagou" que a publicação teste→produção zerou de propósito.
    update public.cobranca_assinaturas
       set pago_pela_primeira_vez_em = coalesce(periodo_pago_desde, relida_em, updated_at)
     where provedor = 'asaas'
       and proximo_vencimento is not null;
  end if;
end $pago_primeira_vez$;

comment on column public.cobranca_assinaturas.pago_pela_primeira_vez_em is
  'Primeira vez que a releitura do provedor disse "já pagou" (Situacao.jaPagou). Gravada por lib/cobranca/sincronizar.ts e nunca apagada, exceto na publicação teste→produção (que zera a conta do provedor) e na isenção (que apaga a linha). Linhas anteriores à migration 9511: preenchida só no Asaas, a partir de proximo_vencimento. Lida pela consulta de assinaturas (ja_pagou).';

-- ── 2. O dono da empresa, como o e-mail da cobrança o escolhe ──────────
-- Admin ativo mais antigo, sem admin da plataforma (ativo), sem vínculo
-- provisório e com e-mail. `user_id` desempata o que `created_at` não decide.
create or replace function public.fn_dono_da_empresa_para_consulta(p_organization_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select uo.user_id
    from public.user_organizations uo
    join auth.users u on u.id = uo.user_id
   where uo.organization_id = p_organization_id
     and uo.role = 'admin'
     and uo.revoked_at is null
     and uo.provisional_until_handover = false
     and coalesce(strpos(u.email, '@'), 0) > 0
     and not exists (
       select 1 from public.platform_admins pa
        where pa.user_id = uo.user_id
          and pa.revoked_at is null
     )
   order by uo.created_at, uo.user_id
   limit 1;
$$;

revoke all on function public.fn_dono_da_empresa_para_consulta(uuid) from public, anon, authenticated;
grant execute on function public.fn_dono_da_empresa_para_consulta(uuid) to service_role;

-- ── 3. O retrato ───────────────────────────────────────────────────────
-- `p_ids` nulo → "o que mudou desde": só empresas cujo dono tem a identidade
-- `p_provedor`, ordem (atualizado_em, id), `p_desde` OU o par do cursor
-- (`p_apos_em`, `p_apos_id`), até `p_limite` linhas (a rota pede uma a mais
-- para saber se há próxima página).
-- `p_ids` preenchido → conferência: uma linha por id pedido; id que não existe
-- sai com `apagada = true`. Empresa sem dono com identidade sai com sujeito nulo.
-- `lido_em` é a hora da leitura, a mesma em todas as linhas de uma chamada.
create or replace function public.fn_parceiro_assinaturas_desde(
  p_provedor text,
  p_desde timestamptz default null,
  p_apos_em timestamptz default null,
  p_apos_id uuid default null,
  p_limite integer default 100,
  p_ids uuid[] default null
)
returns table (
  organization_id uuid,
  apagada boolean,
  nome text,
  lido_em timestamptz,
  atualizado_em timestamptz,
  sujeito text,
  isenta boolean,
  plano_id uuid,
  estado text,
  trial_ate timestamptz,
  ja_pagou boolean,
  suspensa boolean,
  tipo_de_suspensao text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_lido_em timestamptz := now();
  v_provedor text := case when p_provedor ~ '^custom:[a-z0-9-]{2,40}$' then p_provedor end;
  v_limite integer := least(greatest(coalesce(p_limite, 100), 1), 201);
begin
  if p_ids is not null and cardinality(p_ids) > 200 then
    raise exception 'ids_demais: no máximo 200 por conferência' using errcode = '22023';
  end if;

  return query
  with alvo as (
    select o.id, o.display_name, o.status, o.suspended_kind, o.updated_at as org_em,
           public.fn_dono_da_empresa_para_consulta(o.id) as dono
      from public.organizations o
     where p_ids is null or o.id = any(p_ids)
  ),
  retrato as (
    select a.id, a.display_name, a.status, a.suspended_kind,
           ca.organization_id is null as sem_linha,
           ca.plano_id as plano, ca.estado as est, ca.trial_ate as trial,
           ca.pago_pela_primeira_vez_em is not null as pagou,
           (select i.provider_id
              from auth.identities i
             where i.user_id = a.dono
               and i.provider = v_provedor
             order by i.created_at
             limit 1) as suj,
           greatest(
             a.org_em,
             ca.updated_at,
             (select max(uo.updated_at) from public.user_organizations uo where uo.organization_id = a.id),
             (select max(i.created_at)
                from public.user_organizations uo
                join auth.identities i on i.user_id = uo.user_id and i.provider = v_provedor
               where uo.organization_id = a.id
                 and uo.role = 'admin'
                 and uo.revoked_at is null)
           ) as em
      from alvo a
      left join public.cobranca_assinaturas ca on ca.organization_id = a.id
  )
  select r.id, false, r.display_name, v_lido_em, r.em, r.suj, r.sem_linha, r.plano, r.est, r.trial, r.pagou,
         r.status = 'suspended',
         case when r.status = 'suspended'
              then case when r.suspended_kind = 'cobranca' then 'cobranca' else 'administrativa' end
         end
    from retrato r
   where p_ids is not null
      or (
        r.suj is not null
        and (
          case when p_apos_em is not null
               then (r.em, r.id) > (p_apos_em, coalesce(p_apos_id, '00000000-0000-0000-0000-000000000000'::uuid))
               else p_desde is null or r.em >= p_desde
          end
        )
      )
   order by r.em, r.id
   limit case when p_ids is null then v_limite end;

  if p_ids is not null then
    return query
    select pedido.id, true, null::text, v_lido_em, null::timestamptz, null::text, null::boolean, null::uuid,
           null::text, null::timestamptz, null::boolean, null::boolean, null::text
      from (select distinct unnest(p_ids) as id) pedido
     where not exists (select 1 from public.organizations o where o.id = pedido.id);
  end if;
end;
$$;

revoke all on function public.fn_parceiro_assinaturas_desde(text, timestamptz, timestamptz, uuid, integer, uuid[]) from public, anon, authenticated;
grant execute on function public.fn_parceiro_assinaturas_desde(text, timestamptz, timestamptz, uuid, integer, uuid[]) to service_role;

notify pgrst, 'reload schema';
