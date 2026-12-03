-- manifest: **Enriquecimento das empresas (MP1, parte B).** `companies` ganha `maps_estado` (CHECK `ok`/`sem_correspondencia`/`duplicado`/`erro`), `maps_consultado_em`, `site_consultado_em`, `enrichment_retry_at`, `enrichment_tentativas` (o contador que faz a nova tentativa da Receita crescer) e `contatos_extras jsonb` (lista de até 30 itens `{tipo, valor, origem, encontrado_em}`, CHECK de forma). Três tabelas só do servidor (RLS ligada, sem policy, sem permissão para `anon` e `authenticated`): `enriquecimento_config` (o interruptor por organização, desligado por padrão, que controla só o Maps e o site; os tetos mensais por SKU do Google; o último erro do Google), `enriquecimento_uso` (contador mensal por organização e SKU) e `enriquecimento_instalacao` (uma linha: a pausa e o `Retry-After` da fila da Receita, que é uma só para a instalação porque a BrasilAPI limita por origem). Funções novas, só do `service_role`: `fn_enriquecimento_reservar_uso(org, sku, teto)` reserva uma chamada do Google dentro do teto do mês num UPDATE só; `fn_enriquecimento_marcar(org, contato, adicionar, remover)` mexe só em marcações `enr:*`, preserva a ordem das outras e só grava quando muda; o gatilho `trg_enriquecimento_ao_anonimizar` (`after update of is_anonymized` em `contacts`) tira o telefone e o e-mail do titular de `contatos_extras` das empresas da organização. `contact_phones.origem` aceita `enriquecimento`; o kind `enriquecimento_aviso` entra no bloco ÚNICO do `agent_inbox_items_kind_check` (lista inteira reconstruída). Nenhuma função faz HTTP. Idempotente; espelho no apêndice do `supabase/baseline.sql`, antes da VARREDURA anon e fora da janela 9243→VARREDURA. Gate: `tests/invariants/enriquecimento-das-empresas.test.ts`.

-- =====================================================================
-- MP1 — Enriquecimento das empresas, parte B (D11 e D12).
--
-- A fila da Receita roda para toda organização com o módulo de empresas
-- ligado; o interruptor (`enriquecimento_config.ligado`, desligado por padrão)
-- controla só o Google Maps e a leitura do site. Tudo que está aqui é lido e
-- escrito pelo cron com o client de serviço, filtrando `organization_id` à mão;
-- a tela lê pelas rotas, que escolhem colunas.
-- =====================================================================

-- ── 1. Colunas novas em `companies` ────────────────────────────────────
alter table public.companies
  add column if not exists maps_estado text,
  add column if not exists maps_consultado_em timestamptz,
  add column if not exists site_consultado_em timestamptz,
  add column if not exists enrichment_retry_at timestamptz,
  add column if not exists enrichment_tentativas integer not null default 0,
  add column if not exists contatos_extras jsonb not null default '[]'::jsonb;

alter table public.companies drop constraint if exists companies_maps_estado_check;
alter table public.companies add constraint companies_maps_estado_check
  check (maps_estado is null or maps_estado in ('ok', 'sem_correspondencia', 'duplicado', 'erro'));

alter table public.companies drop constraint if exists companies_contatos_extras_lista;
alter table public.companies add constraint companies_contatos_extras_lista
  check (jsonb_typeof(contatos_extras) = 'array' and jsonb_array_length(contatos_extras) <= 30);

comment on column public.companies.contatos_extras is
  'MP1 D11.6: todo telefone, WhatsApp, e-mail e site achado pelo enriquecimento (Receita, Google Maps, site da empresa), inclusive o que não coube em phone/email. Lista de {tipo: whatsapp|celular|fixo|email|site, valor (E.164 ou minúsculas), origem: receita|maps|site, encontrado_em}; sem repetição por (tipo, valor), até 30 itens, nada é apagado pelo enriquecimento. Entra na exportação LGPD do titular ligado à empresa; o gatilho trg_enriquecimento_ao_anonimizar tira dali o telefone e o e-mail de quem foi anonimizado.';
comment on column public.companies.enrichment_retry_at is
  'MP1 D11.1: a fila da Receita só pega a empresa pending depois disto. Cresce a cada falha transitória (429, 5xx, tempo esgotado). Nulo = já pode.';

-- A fila da Receita: pending/processing com CNPJ, a empresa criada por gente na frente.
create index if not exists companies_fila_da_receita_idx
  on public.companies ((created_by is null), created_at)
  where enrichment_status in ('pending', 'processing') and normalized_cnpj is not null;

-- ── 2. O interruptor e os tetos, por organização ───────────────────────
create table if not exists public.enriquecimento_config (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  ligado boolean not null default false,
  teto_text_search integer not null default 4500,
  teto_details integer not null default 900,
  maps_ultimo_erro text,
  maps_ultimo_erro_detalhe text,
  maps_ultimo_erro_em timestamptz,
  alterado_por uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint enriquecimento_config_tetos
    check (teto_text_search between 0 and 1000000 and teto_details between 0 and 1000000),
  constraint enriquecimento_config_erro
    check (maps_ultimo_erro is null or maps_ultimo_erro in ('api_desativada', 'chave_recusada', 'cota', 'rede', 'desconhecido'))
);

-- ── 3. O uso do Google, por mês e SKU ──────────────────────────────────
create table if not exists public.enriquecimento_uso (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  mes date not null,
  sku text not null,
  quantidade integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (organization_id, mes, sku),
  constraint enriquecimento_uso_sku check (sku in ('text_search_pro', 'place_details_enterprise')),
  constraint enriquecimento_uso_quantidade check (quantidade >= 0)
);

-- ── 4. A fila da Receita é uma só para a instalação ────────────────────
create table if not exists public.enriquecimento_instalacao (
  id smallint primary key default 1,
  receita_proxima_em timestamptz,
  receita_recusas_seguidas integer not null default 0,
  receita_pausada_ate timestamptz,
  updated_at timestamptz not null default now(),
  constraint enriquecimento_instalacao_uma_linha check (id = 1)
);
insert into public.enriquecimento_instalacao (id) values (1) on conflict (id) do nothing;

-- ── 5. Só do servidor ──────────────────────────────────────────────────
alter table public.enriquecimento_config enable row level security;
revoke all on public.enriquecimento_config from public, anon, authenticated;
grant select, insert, update, delete on public.enriquecimento_config to service_role;
alter table public.enriquecimento_uso enable row level security;
revoke all on public.enriquecimento_uso from public, anon, authenticated;
grant select, insert, update, delete on public.enriquecimento_uso to service_role;
alter table public.enriquecimento_instalacao enable row level security;
revoke all on public.enriquecimento_instalacao from public, anon, authenticated;
grant select, insert, update, delete on public.enriquecimento_instalacao to service_role;

-- ── 6. Reservar uma chamada do Google dentro do teto do mês ────────────
-- Um UPDATE só: duas execuções ao mesmo tempo não passam juntas do teto. O mês
-- é o do calendário em America/Sao_Paulo. Devolve false quando o teto chegou
-- (ou é zero) e, nesse caso, não conta nada.
create or replace function public.fn_enriquecimento_reservar_uso(p_org uuid, p_sku text, p_teto integer)
returns boolean language plpgsql security definer
set search_path = '' as $fn$
declare
  v_mes date := (date_trunc('month', pg_catalog.now() at time zone 'America/Sao_Paulo'))::date;
begin
  if p_teto is null or p_teto < 1 then
    return false;
  end if;
  insert into public.enriquecimento_uso as u (organization_id, mes, sku, quantidade)
  values (p_org, v_mes, p_sku, 1)
  on conflict (organization_id, mes, sku) do update
     set quantidade = u.quantidade + 1, updated_at = pg_catalog.now()
   where u.quantidade < p_teto;
  return found;
end;
$fn$;
revoke all on function public.fn_enriquecimento_reservar_uso(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.fn_enriquecimento_reservar_uso(uuid, text, integer) to service_role;

-- ── 7. Marcações `enr:*` na ficha ──────────────────────────────────────
-- Acrescenta e tira só marcações que começam com `enr:`; as outras ficam como
-- estão, na ordem em que estão. Só grava quando o conjunto muda (devolve true).
-- Ficha anonimizada, mesclada ou de outra organização não é tocada.
create or replace function public.fn_enriquecimento_marcar(p_org uuid, p_contato uuid, p_adicionar text[], p_remover text[])
returns boolean language plpgsql security definer
set search_path = '' as $fn$
declare
  v_atual text[];
  v_novas text[];
begin
  select coalesce(c.tags, '{}'::text[]) into v_atual
    from public.contacts c
   where c.organization_id = p_org and c.id = p_contato
     and c.is_anonymized is not true and c.is_merged_into is null
   for update;
  if not found then
    return false;
  end if;
  v_novas := array(
    select u.t from unnest(v_atual) with ordinality as u(t, i)
     where not (u.t like 'enr:%' and u.t = any(coalesce(p_remover, '{}'::text[])))
     order by u.i);
  v_novas := v_novas || array(
    select distinct a.t from unnest(coalesce(p_adicionar, '{}'::text[])) as a(t)
     where a.t like 'enr:%' and not (a.t = any(v_novas))
     order by a.t);
  if v_novas = v_atual then
    return false;
  end if;
  update public.contacts set tags = v_novas, updated_at = pg_catalog.now()
   where organization_id = p_org and id = p_contato;
  return true;
end;
$fn$;
revoke all on function public.fn_enriquecimento_marcar(uuid, uuid, text[], text[]) from public, anon, authenticated;
grant execute on function public.fn_enriquecimento_marcar(uuid, uuid, text[], text[]) to service_role;

-- ── 8. LGPD: o titular anonimizado sai de `contatos_extras` ────────────
-- O site de uma empresa pequena costuma publicar o celular do dono. Quando a
-- ficha dele é anonimizada, o número e o e-mail dele saem da lista de toda
-- empresa da organização (o resto da lista fica). Lê o OLD: o UPDATE da
-- anonimização zera telefone e e-mail na mesma instrução.
create or replace function public.fn_enriquecimento_ao_anonimizar()
returns trigger language plpgsql security definer
set search_path = '' as $fn$
declare
  v_valores text[];
begin
  v_valores := array_remove(array[
    public.fn_telefone_canonico(old.phone_number),
    nullif(lower(trim(coalesce(old.email, ''))), '')
  ], null);
  v_valores := v_valores || coalesce(array(
    select public.fn_telefone_canonico(p.phone_number)
      from public.contact_phones p
     where p.organization_id = old.organization_id and p.contact_id = old.id), '{}'::text[]);
  if coalesce(array_length(v_valores, 1), 0) = 0 then
    return new;
  end if;
  update public.companies co
     set contatos_extras = coalesce((
           select jsonb_agg(item order by ord)
             from jsonb_array_elements(co.contatos_extras) with ordinality as e(item, ord)
            where not ((item->>'valor') = any(v_valores))), '[]'::jsonb)
   where co.organization_id = old.organization_id
     and exists (
       select 1 from jsonb_array_elements(co.contatos_extras) as e(item)
        where (item->>'valor') = any(v_valores));
  return new;
end;
$fn$;
revoke all on function public.fn_enriquecimento_ao_anonimizar() from public, anon, authenticated;

drop trigger if exists trg_enriquecimento_ao_anonimizar on public.contacts;
create trigger trg_enriquecimento_ao_anonimizar
  after update of is_anonymized on public.contacts
  for each row when (new.is_anonymized = true and coalesce(old.is_anonymized, false) = false)
  execute function public.fn_enriquecimento_ao_anonimizar();

-- ── 9. Telefone extra com origem `enriquecimento` ──────────────────────
alter table public.contact_phones drop constraint if exists contact_phones_origem_check;
alter table public.contact_phones add constraint contact_phones_origem_check
  check (origem in ('manual', 'fusao', 'importacao', 'prospeccao', 'whatsapp', 'enriquecimento'));

notify pgrst, 'reload schema';

-- ── 10. Aviso na Central: kind `enriquecimento_aviso` ──────────────────
-- Reconstrói o CHECK com a lista INTEIRA do bloco único do baseline (gate
-- `tests/unit/kind-check-migration-x-baseline.test.ts`), mais `enriquecimento_aviso`.
do $$
begin
  alter table public.agent_inbox_items
    drop constraint if exists agent_inbox_items_kind_check;
  alter table public.agent_inbox_items
    add constraint agent_inbox_items_kind_check check (kind in (
    'appointment_outcome_required',
    'appointment_recovery_review',
    'qr_rescan',
    'routing_unassigned',
    'job_dead',
    'event_dead',
    'budget_exceeded',
    'handoff',
    'promotion_review',
    'judge_unaligned',
    'followup_dead',
    'snooze_expired',
    'next_action_ambiguous',
    'risk_backlog_seeded',
    'reactivation_expired',
    'capabilities_missing',
    'message_send_stuck',
    'midia_nao_lida',
    'channel_template_review',
    'channel_number_alert',
    'promise_unfulfilled',
    'contact_proposal_expired',
    'budget_warning',
    'conhecimento_nao_indexado',
    'voice_call_missed',
    'case_stale',
    'aviso_de_caso_nao_entregue',
    'followup_sem_agente',
    'canal_mudo_sem_numero',
    'proposal_expired_notice',
    'proposal_acceptance_rate_drop',
    'proposal_promised_not_created',
    'proposta_travada',
    'proposta_pronta_para_revisao',
    'org_reativada',
    'jev_pedido_de_humano',
    'jev_parar_de_receber',
    'canal_pausado',
    'cobranca',
    'email_de_login_trocado',
    'task_due',
    'task_overdue',
    'recuperacao_da_queda',
    'cliente_sem_resposta_na_queda',
    'assinatura_desconectada',
    'channel_template_review_direct',
    'routing_ia_wait_expired',
    'followup_descartado',
    'bling_aviso',
    'enriquecimento_aviso',
    'other'
  ));
end $$;

notify pgrst, 'reload schema';
