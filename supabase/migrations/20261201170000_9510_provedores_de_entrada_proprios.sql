-- 9510_provedores_de_entrada_proprios — F3: "Entrar com <provedor>" (OIDC próprio no GoTrue).
--
-- manifest: **Provedores de entrada próprios: a ligação a uma conta que já existe é decidida no banco.** Tabela `public.pedidos_de_conexao_de_conta` (usuário, provedor `custom:<slug>`, validade de 5 min, uso único; RLS: a sessão só INSERE o próprio pedido, nas colunas `user_id` e `provider`) e trigger `BEFORE INSERT` em `auth.identities` (`fn_guarda_identidade_propria`, `security definer`, sem HTTP) que, só para `provider like 'custom:%'`, recusa com `raise` quando o usuário é admin da plataforma (sempre) ou quando ele já tinha outra identidade e não há pedido válido — e consome o pedido quando aceita. A recusa desfaz a transação do GoTrue inteira (nem identidade, nem metadado, nem senha apagada) e volta como `error=server_error` no `redirect_to`: medido no passo zero (`evidence/f3-login-unico/passo-zero/`), GoTrue v2.196.0 + `supabase/postgres:17.6.1.136`, trigger criada pela conta `postgres` que aplica o baseline. Conta nova (sem outra identidade) e quem já está ligado passam. Uma segunda função (`fn_pedidos_de_conexao_limpar`, gatilho `AFTER INSERT` na tabela) apaga os pedidos vencidos ou usados da mesma pessoa a cada pedido novo, para a tabela não crescer. Gate: `tests/invariants/identidade-propria-guarda.test.ts`.
--
-- ═══ Por que no banco, e não no `/auth/callback` ═══
--
-- Sem trava, o GoTrue liga sozinho a identidade nova a uma conta com o mesmo
-- e-mail verificado (`external.go`, `createAccountFromExternalIdentity`) — e faz
-- isso ANTES de devolver o navegador ao CRM. Quem iniciou o login pode trocar o
-- `code` direto no `/token` do GoTrue e nunca passar pelo nosso callback. O
-- único ponto que nenhum caminho pula é a transação em que o GoTrue grava a
-- identidade: um `raise` aqui desfaz tudo o que ela gravou.
--
-- Se o e-mail da conta antiga não estava confirmado, a ligação automática ainda
-- APAGA a senha e as outras identidades (`external.go:407-417`). A recusa
-- acontece no insert da identidade, que vem depois — e desfaz a transação inteira,
-- apagamento incluído (passo zero, caso 5: a senha continua lá).
--
-- ═══ O que este arquivo NÃO faz ═══
--
-- - Não faz HTTP (anti-pattern 9). Só lê e escreve tabelas.
-- - Não toca provedor que não seja `custom:%` (e-mail, Google, telefone…).
-- - Não interfere em quem JÁ está ligado: o GoTrue não insere identidade de novo.
--
-- ═══ Por que a tabela não tem `organization_id` ═══
--
-- O pedido é da PESSOA (auth.users), não de uma organização: a mesma conta pode
-- estar em várias empresas, e a identidade que ela liga vale para todas. É o
-- mesmo nível de `auth.identities`. Isolamento é por `user_id = auth.uid()`.

create table if not exists public.pedidos_de_conexao_de_conta (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null,
  expira_em timestamptz not null default (now() + interval '5 minutes'),
  usado_em timestamptz,
  created_at timestamptz not null default now(),
  constraint pedidos_de_conexao_de_conta_provider_check
    check (provider ~ '^custom:[a-z0-9-]{2,40}$'),
  constraint pedidos_de_conexao_de_conta_prazo_check
    check (expira_em <= created_at + interval '5 minutes')
);

comment on table public.pedidos_de_conexao_de_conta is
  'F3 (D4.2): pedido de conexão de um provedor de entrada próprio (custom:<slug>) a uma conta que já existe, feito por Perfil › Contas conectadas. Vale 5 min e é de uso único: a trigger fn_guarda_identidade_propria em auth.identities o consome ao aceitar a ligação. A sessão só INSERE o próprio pedido (colunas user_id e provider); ninguém de fora lê, altera ou apaga.';

create index if not exists pedidos_de_conexao_de_conta_abertos_idx
  on public.pedidos_de_conexao_de_conta (user_id, provider)
  where usado_em is null;

alter table public.pedidos_de_conexao_de_conta enable row level security;

-- A sessão grava o PRÓPRIO pedido e nada mais: sem SELECT, UPDATE ou DELETE, e o
-- INSERT só nas duas colunas — validade, uso e data saem dos defaults, então não
-- há como forjar um pedido que vale por mais de 5 min ou já nasce usado.
revoke all on table public.pedidos_de_conexao_de_conta from anon, authenticated;
grant insert (user_id, provider) on table public.pedidos_de_conexao_de_conta to authenticated;
grant all on table public.pedidos_de_conexao_de_conta to service_role;

drop policy if exists "pedidos_de_conexao_de_conta_insert_proprio" on public.pedidos_de_conexao_de_conta;
create policy "pedidos_de_conexao_de_conta_insert_proprio" on public.pedidos_de_conexao_de_conta
  for insert to authenticated
  with check (user_id = (select auth.uid()));

-- ---- A trava da D4.1 ----
create or replace function public.fn_guarda_identidade_propria() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v_pedido uuid;
begin
  if new.provider is null or new.provider not like 'custom:%' then
    return new;
  end if;

  -- Admin da plataforma entra só com senha: o provedor de fora não vira chave
  -- da instalação inteira, nem com pedido.
  if exists (
    select 1 from public.platform_admins pa
     where pa.user_id = new.user_id and pa.revoked_at is null
  ) then
    raise exception 'identidade_propria_recusada';
  end if;

  -- Conta que JÁ existia (tem outra identidade): só com pedido válido, feito de
  -- dentro do CRM, e o pedido é consumido aqui, na mesma transação.
  if exists (select 1 from auth.identities i where i.user_id = new.user_id) then
    select p.id into v_pedido
      from public.pedidos_de_conexao_de_conta p
     where p.user_id = new.user_id
       and p.provider = new.provider
       and p.usado_em is null
       and p.expira_em > now()
     order by p.created_at desc
     limit 1
     for update;

    if v_pedido is null then
      raise exception 'identidade_propria_recusada';
    end if;

    update public.pedidos_de_conexao_de_conta set usado_em = now() where id = v_pedido;
  end if;

  return new;
end
$$;

revoke execute on function public.fn_guarda_identidade_propria() from public, anon, authenticated;

-- ---- A tabela não cresce: cada pedido novo leva embora os vencidos e usados da pessoa ----
create or replace function public.fn_pedidos_de_conexao_limpar() returns trigger
  language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.pedidos_de_conexao_de_conta p
   where p.user_id = new.user_id
     and p.id <> new.id
     and (p.usado_em is not null or p.expira_em < now());
  return null;
end
$$;

revoke execute on function public.fn_pedidos_de_conexao_limpar() from public, anon, authenticated;

drop trigger if exists trg_pedidos_de_conexao_limpar on public.pedidos_de_conexao_de_conta;
create trigger trg_pedidos_de_conexao_limpar
  after insert on public.pedidos_de_conexao_de_conta
  for each row execute function public.fn_pedidos_de_conexao_limpar();

-- ---- O gatilho em auth.identities ----
-- `auth.identities` é do GoTrue (dono `supabase_auth_admin`); a conta `postgres`
-- tem TRIGGER nela (medido no passo zero). Sem a tabela — banco em que o GoTrue
-- ainda não rodou — não há o que guardar: o aviso fica no log e a próxima
-- aplicação (o `update.sh` reaplica tudo) cria o gatilho.
do $guarda_identidade$ begin
  if to_regclass('auth.identities') is null then
    raise warning 'auth.identities não existe: gatilho trg_guarda_identidade_propria não criado';
    return;
  end if;
  drop trigger if exists trg_guarda_identidade_propria on auth.identities;
  create trigger trg_guarda_identidade_propria
    before insert on auth.identities
    for each row execute function public.fn_guarda_identidade_propria();
end $guarda_identidade$;
