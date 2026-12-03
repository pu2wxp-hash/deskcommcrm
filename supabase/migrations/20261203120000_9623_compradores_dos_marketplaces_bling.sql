-- manifest: **Compradores dos marketplaces lidos do Bling (MP1, parte A).** Nove tabelas só do servidor (RLS ligada, sem policy, sem permissão para `anon` e `authenticated`): `bling_conexoes` (credenciais e tokens cifrados com `fn_encrypt_oauth`; conta do Bling única entre conexões não desconectadas), `bling_estado` (fase, `geracao`, aluguel, mapas, cursores, uso), `bling_compradores` (único por organização + conta + `doc_hash`), `bling_comprador_contatos` (cada contato do Bling pertence a um comprador), `bling_pedidos` (fonte da classificação; `orders` é a projeção), `bling_marcas` (HMAC com sal por linha do documento de quem foi anonimizado), `bling_envios_ao_funil` (fila do "Levar ao funil"), `bling_execucoes` (log das fases, sem dado pessoal) e `bling_instalacao` (uma linha, teto de chamadas ao `/oauth/token` da instalação). Funções novas: `fn_bling_regravar_marcacoes(org, contato, novas)` troca só as marcações `mkt`/`mkt:*`, numa instrução, e só quando o conjunto muda; `fn_bling_documento_marcado(org, doc_hash)` responde se o documento pertence a um titular anonimizado; `fn_bling_reservar_token(teto)` reserva, num UPDATE só, uma chamada ao `/oauth/token` dentro do teto de 60 s da instalação; o gatilho `trg_bling_ao_anonimizar` (`after update of is_anonymized` em `contacts`) deixa o comprador ignorado para sempre, apaga CPF, CNPJ, nome, agregados e as linhas de `bling_pedidos`, e troca o `doc_hash` pela marca. O kind `bling_aviso` entra no bloco ÚNICO do `agent_inbox_items_kind_check` (lista inteira reconstruída aqui, igual ao baseline). Nenhuma função faz HTTP. Idempotente; espelho no apêndice do `supabase/baseline.sql`, antes da VARREDURA anon e fora da janela 9243→VARREDURA. Gate: `tests/invariants/bling-compradores.test.ts`.

-- =====================================================================
-- MP1 — Compradores dos marketplaces (Bling), parte A.
--
-- Tudo aqui é só do servidor: a integração roda pelo cron com o client de
-- serviço e filtra `organization_id` à mão. Nenhum membro da organização lê
-- estas tabelas pelo PostgREST; a tela lê pelas rotas, que escolhem colunas.
-- =====================================================================

-- ── 1. Conexão ─────────────────────────────────────────────────────────
create table if not exists public.bling_conexoes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null unique references public.organizations(id) on delete cascade,
  estado text not null default 'sem_credenciais',
  client_id_cifrado bytea,
  client_secret_cifrado bytea,
  access_token_cifrado bytea,
  refresh_token_cifrado bytea,
  access_expira_em timestamptz,
  renovando_ate timestamptz,
  renovacao_estourou_em timestamptz,
  ultima_renovacao_em timestamptz,
  bling_empresa_id text,
  bling_empresa_nome text,
  conectado_em timestamptz,
  conectado_por uuid,
  desconectado_em timestamptz,
  motivo text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint bling_conexoes_estado_check
    check (estado in ('sem_credenciais', 'pronta', 'conectada', 'precisa_reconectar', 'desconectada'))
);
create unique index if not exists bling_conexoes_conta_unica
  on public.bling_conexoes(bling_empresa_id)
  where bling_empresa_id is not null and estado in ('conectada', 'precisa_reconectar');

-- ── 2. Estado da integração ────────────────────────────────────────────
create table if not exists public.bling_estado (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  pipeline_id uuid references public.crm_pipelines(id) on delete set null,
  fase text,
  geracao bigint not null default 0,
  executando_ate timestamptz,
  mapa_lojas jsonb not null default '{}'::jsonb,
  situacoes_marcadas jsonb not null default '{}'::jsonb,
  familias jsonb not null default '{}'::jsonb,
  faixas jsonb not null default '{"ticket_baixo": 150, "ticket_alto": 400}'::jsonb,
  teto_diario integer not null default 50000,
  cursores jsonb not null default '{}'::jsonb,
  cache jsonb not null default '{}'::jsonb,
  ensaio jsonb,
  ensaio_desde timestamptz,
  importado_em timestamptz,
  importado_por uuid,
  uso_dia date,
  uso_chamadas integer not null default 0,
  bloqueado_dia_desde timestamptz,
  proximo_teste_em timestamptz,
  dias_no_teto integer not null default 0,
  falhas_seguidas integer not null default 0,
  ultimo_erro text,
  ultimo_erro_em timestamptz,
  recalcular_tudo boolean not null default false,
  ultimo_recalculo_dia date,
  ultimo_incremental_em timestamptz,
  ultimos_sumidos_em timestamptz,
  ultima_execucao_em timestamptz,
  updated_at timestamptz not null default now(),
  constraint bling_estado_fase_check check (fase is null or fase in (
    'lendo', 'detalhando_contatos', 'aguardando_importar', 'materializando', 'completando', 'em_dia')),
  constraint bling_estado_teto_check check (teto_diario between 100 and 120000),
  constraint bling_estado_objetos_check check (
    jsonb_typeof(mapa_lojas) = 'object' and jsonb_typeof(situacoes_marcadas) = 'object'
    and jsonb_typeof(familias) = 'object' and jsonb_typeof(faixas) = 'object'
    and jsonb_typeof(cursores) = 'object' and jsonb_typeof(cache) = 'object')
);

-- ── 3. Compradores ─────────────────────────────────────────────────────
create table if not exists public.bling_compradores (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  bling_empresa_id text not null,
  doc_tipo text not null,
  doc_hash text not null,
  cpf_hash text,
  cpf_cifrado bytea,
  cnpj text,
  tipo_pessoa text,
  nome text,
  dados jsonb not null default '{}'::jsonb,
  detalhado_em timestamptz,
  contact_id uuid references public.contacts(id) on delete set null,
  company_id uuid references public.companies(id) on delete set null,
  materializado_em timestamptz,
  ignorado boolean not null default false,
  ignorado_motivo text,
  ignorado_em timestamptz,
  ignorado_para_sempre boolean not null default false,
  congelado boolean not null default false,
  agregados jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint bling_compradores_doc_tipo_check
    check (doc_tipo in ('cpf', 'cnpj', 'sem_documento', 'doc_invalido', 'estrangeiro', 'apagado')),
  constraint bling_compradores_cpf_par_check check ((cpf_hash is null) = (cpf_cifrado is null)),
  constraint bling_compradores_motivo_check check (ignorado_motivo is null or ignorado_motivo in (
    'apagado_por_uma_pessoa', 'anonimizado'))
);
create unique index if not exists bling_compradores_documento_unico
  on public.bling_compradores(organization_id, bling_empresa_id, doc_hash);
create index if not exists bling_compradores_contato
  on public.bling_compradores(organization_id, contact_id) where contact_id is not null;
create index if not exists bling_compradores_contact_id
  on public.bling_compradores(contact_id) where contact_id is not null;

create table if not exists public.bling_comprador_contatos (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  bling_empresa_id text not null,
  bling_contato_id bigint not null,
  comprador_id uuid not null references public.bling_compradores(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (organization_id, bling_empresa_id, bling_contato_id)
);
create index if not exists bling_comprador_contatos_comprador
  on public.bling_comprador_contatos(comprador_id);

-- ── 4. Pedidos ─────────────────────────────────────────────────────────
create table if not exists public.bling_pedidos (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  bling_empresa_id text not null,
  id bigint not null,
  numero text,
  numero_loja text,
  data date not null,
  total numeric(14, 2) not null default 0,
  total_produtos numeric(14, 2),
  situacao_id bigint,
  situacao_valor integer,
  loja_id bigint not null default 0,
  bling_contato_id bigint,
  contato_nome text,
  contato_tipo text,
  doc_hash text,
  comprador_id uuid references public.bling_compradores(id) on delete set null,
  detalhe jsonb,
  detalhado_em timestamptz,
  visto_em timestamptz not null default now(),
  contou_em timestamptz,
  excluido boolean not null default false,
  excluido_em timestamptz,
  updated_at timestamptz not null default now(),
  primary key (organization_id, bling_empresa_id, id)
);
create index if not exists bling_pedidos_comprador
  on public.bling_pedidos(comprador_id) where comprador_id is not null;
create index if not exists bling_pedidos_data
  on public.bling_pedidos(organization_id, bling_empresa_id, data);

-- ── 5. Marca de quem foi anonimizado ───────────────────────────────────
create table if not exists public.bling_marcas (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  sal bytea not null,
  marca_doc bytea not null,
  created_at timestamptz not null default now()
);
create index if not exists bling_marcas_org on public.bling_marcas(organization_id);

-- ── 6. Fila do "Levar ao funil" ────────────────────────────────────────
create table if not exists public.bling_envios_ao_funil (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  pedido_por uuid,
  filtro jsonb not null default '{}'::jsonb,
  quantidade integer not null,
  selecionados jsonb not null default '[]'::jsonb,
  cursor integer not null default 0,
  criados integer not null default 0,
  pulados jsonb not null default '{}'::jsonb,
  estado text not null default 'na_fila',
  erro text,
  created_at timestamptz not null default now(),
  concluido_em timestamptz,
  constraint bling_envios_estado_check check (estado in ('na_fila', 'concluido', 'falhou')),
  constraint bling_envios_quantidade_check check (quantidade between 1 and 300)
);
create index if not exists bling_envios_na_fila
  on public.bling_envios_ao_funil(organization_id, created_at) where estado = 'na_fila';

-- ── 7. Log das execuções (sem dado pessoal) ────────────────────────────
create table if not exists public.bling_execucoes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  fase text not null,
  iniciado_em timestamptz not null default now(),
  terminado_em timestamptz,
  chamadas integer not null default 0,
  contagens jsonb not null default '{}'::jsonb,
  efeito boolean not null default false,
  erro text
);
create index if not exists bling_execucoes_org
  on public.bling_execucoes(organization_id, iniciado_em desc);

-- ── 8. Teto da instalação no /oauth/token ──────────────────────────────
create table if not exists public.bling_instalacao (
  id smallint primary key default 1,
  janela_inicio timestamptz not null default now(),
  chamadas_token integer not null default 0,
  constraint bling_instalacao_uma_linha check (id = 1)
);
insert into public.bling_instalacao (id) values (1) on conflict (id) do nothing;

-- ── 9. Só do servidor ──────────────────────────────────────────────────
alter table public.bling_conexoes enable row level security;
revoke all on public.bling_conexoes from public, anon, authenticated;
grant select, insert, update, delete on public.bling_conexoes to service_role;
alter table public.bling_estado enable row level security;
revoke all on public.bling_estado from public, anon, authenticated;
grant select, insert, update, delete on public.bling_estado to service_role;
alter table public.bling_compradores enable row level security;
revoke all on public.bling_compradores from public, anon, authenticated;
grant select, insert, update, delete on public.bling_compradores to service_role;
alter table public.bling_comprador_contatos enable row level security;
revoke all on public.bling_comprador_contatos from public, anon, authenticated;
grant select, insert, update, delete on public.bling_comprador_contatos to service_role;
alter table public.bling_pedidos enable row level security;
revoke all on public.bling_pedidos from public, anon, authenticated;
grant select, insert, update, delete on public.bling_pedidos to service_role;
alter table public.bling_marcas enable row level security;
revoke all on public.bling_marcas from public, anon, authenticated;
grant select, insert, update, delete on public.bling_marcas to service_role;
alter table public.bling_envios_ao_funil enable row level security;
revoke all on public.bling_envios_ao_funil from public, anon, authenticated;
grant select, insert, update, delete on public.bling_envios_ao_funil to service_role;
alter table public.bling_execucoes enable row level security;
revoke all on public.bling_execucoes from public, anon, authenticated;
grant select, insert, update, delete on public.bling_execucoes to service_role;
alter table public.bling_instalacao enable row level security;
revoke all on public.bling_instalacao from public, anon, authenticated;
grant select, insert, update, delete on public.bling_instalacao to service_role;

-- ── 10. Marcações `mkt` numa instrução ─────────────────────────────────
-- Troca só `mkt` e `mkt:*`; o resto das marcações da ficha fica como está. Só
-- grava quando o conjunto muda (devolve true nesse caso). Ficha anonimizada ou
-- de outra organização não é tocada.
create or replace function public.fn_bling_regravar_marcacoes(p_org uuid, p_contato uuid, p_novas text[])
returns boolean language plpgsql security definer
set search_path = public, pg_temp as $fn$
declare
  v_mudou boolean := false;
begin
  update public.contacts c
     set tags = array(
           select distinct x from unnest(
             array(select t from unnest(coalesce(c.tags, '{}'::text[])) t where t <> 'mkt' and t not like 'mkt:%')
             || array(select t from unnest(coalesce(p_novas, '{}'::text[])) t where t = 'mkt' or t like 'mkt:%')
           ) x order by x),
         updated_at = now()
   where c.organization_id = p_org
     and c.id = p_contato
     and c.is_anonymized is not true
     and array(select t from unnest(coalesce(c.tags, '{}'::text[])) t where t = 'mkt' or t like 'mkt:%' order by t)
         is distinct from
         array(select distinct t from unnest(coalesce(p_novas, '{}'::text[])) t where t = 'mkt' or t like 'mkt:%' order by t)
  returning true into v_mudou;
  return coalesce(v_mudou, false);
end $fn$;
revoke all on function public.fn_bling_regravar_marcacoes(uuid, uuid, text[]) from public, anon, authenticated;
grant execute on function public.fn_bling_regravar_marcacoes(uuid, uuid, text[]) to service_role;

-- ── 11. O documento pertence a alguém anonimizado? ─────────────────────
create or replace function public.fn_bling_documento_marcado(p_org uuid, p_doc_hash text)
returns boolean language sql stable
set search_path = public, extensions, pg_temp as $fn$
  select p_doc_hash is not null and exists (
    select 1 from public.bling_marcas m
     where m.organization_id = p_org
       and m.marca_doc = hmac(convert_to(p_doc_hash, 'UTF8'), m.sal, 'sha256')
  );
$fn$;
revoke all on function public.fn_bling_documento_marcado(uuid, text) from public, anon, authenticated;
grant execute on function public.fn_bling_documento_marcado(uuid, text) to service_role;

-- ── 12. Anonimizar alcança o comprador ─────────────────────────────────
-- O comprador fica ignorado para sempre (sem "Liberar"), perde CPF, CNPJ, nome,
-- dados e agregados, e os pedidos dele saem de `bling_pedidos`. O `doc_hash`
-- vira uma marca HMAC com sal próprio, guardada em `bling_marcas`, e no lugar
-- dele fica um texto sem dado pessoal. Os ids de contato do Bling ficam como
-- marca (ids internos do Bling, sem dado pessoal): a leitura não os recria.
create or replace function public.fn_bling_ao_anonimizar()
returns trigger language plpgsql security definer
set search_path = public, extensions, pg_temp as $fn$
declare
  r record;
  v_sal bytea;
begin
  for r in
    select b.id, b.doc_hash, b.doc_tipo
      from public.bling_compradores b
     where b.organization_id = new.organization_id
       and b.contact_id = new.id
  loop
    if r.doc_tipo in ('cpf', 'cnpj') then
      v_sal := gen_random_bytes(32);
      insert into public.bling_marcas (organization_id, sal, marca_doc)
      values (new.organization_id, v_sal, hmac(convert_to(r.doc_hash, 'UTF8'), v_sal, 'sha256'));
    end if;
    delete from public.bling_pedidos p
     where p.organization_id = new.organization_id
       and (p.comprador_id = r.id or p.doc_hash = r.doc_hash
            or p.bling_contato_id in (select cc.bling_contato_id from public.bling_comprador_contatos cc
                                       where cc.comprador_id = r.id));
    update public.bling_compradores
       set doc_hash = 'apagado:' || r.id::text,
           doc_tipo = 'apagado',
           cpf_hash = null,
           cpf_cifrado = null,
           cnpj = null,
           nome = null,
           dados = '{}'::jsonb,
           agregados = '{}'::jsonb,
           ignorado = true,
           ignorado_para_sempre = true,
           ignorado_motivo = 'anonimizado',
           ignorado_em = now(),
           updated_at = now()
     where id = r.id;
  end loop;
  return null;
end $fn$;
revoke all on function public.fn_bling_ao_anonimizar() from public, anon, authenticated, service_role;

drop trigger if exists trg_bling_ao_anonimizar on public.contacts;
create trigger trg_bling_ao_anonimizar after update of is_anonymized on public.contacts
  for each row when (new.is_anonymized and not old.is_anonymized)
  execute function public.fn_bling_ao_anonimizar();

-- ── 13. Teto da instalação no /oauth/token, atômico ────────────────────
-- Uma chamada ao `/oauth/token` só sai se couber no teto da janela de 60 s da
-- instalação (D2: o Bling bloqueia o IP depois de 20 em 60 s). Um UPDATE só,
-- com o RETURNING dizendo se coube.
create or replace function public.fn_bling_reservar_token(p_teto integer)
returns boolean language sql security definer
set search_path = public, pg_temp as $fn$
  update public.bling_instalacao
     set janela_inicio = case when janela_inicio < now() - interval '60 seconds' then now() else janela_inicio end,
         chamadas_token = case when janela_inicio < now() - interval '60 seconds' then 1 else chamadas_token + 1 end
   where id = 1
     and (janela_inicio < now() - interval '60 seconds' or chamadas_token < p_teto)
  returning true;
$fn$;
revoke all on function public.fn_bling_reservar_token(integer) from public, anon, authenticated;
grant execute on function public.fn_bling_reservar_token(integer) to service_role;

notify pgrst, 'reload schema';

-- ── 10. Aviso na Central: kind `bling_aviso` ───────────────────────────
-- Reconstrói o CHECK com a lista INTEIRA do bloco único do baseline (gate
-- `tests/unit/kind-check-migration-x-baseline.test.ts`), mais `bling_aviso`.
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
    'other'
  ));
end $$;
