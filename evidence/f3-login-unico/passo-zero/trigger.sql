-- Rascunho do passo zero (F3 §5.9): o desenho da D4.1, aplicado como `postgres`.
create table if not exists public.pedidos_de_conexao_de_conta (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider ~ '^custom:[a-z0-9-]{2,40}$'),
  expira_em timestamptz not null default (now() + interval '5 minutes'),
  usado_em timestamptz,
  created_at timestamptz not null default now()
);

create or replace function public.fn_guarda_identidade_propria() returns trigger
  language plpgsql security definer set search_path = ''
as $$
declare
  v_pedido uuid;
begin
  if new.provider not like 'custom:%' then
    return new;
  end if;
  if exists (select 1 from public.platform_admins pa where pa.user_id = new.user_id and pa.revoked_at is null) then
    raise exception 'identidade_propria_recusada';
  end if;
  if exists (select 1 from auth.identities i where i.user_id = new.user_id) then
    select p.id into v_pedido
      from public.pedidos_de_conexao_de_conta p
     where p.user_id = new.user_id and p.provider = new.provider
       and p.usado_em is null and p.expira_em > now()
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

drop trigger if exists trg_guarda_identidade_propria on auth.identities;
create trigger trg_guarda_identidade_propria
  before insert on auth.identities
  for each row execute function public.fn_guarda_identidade_propria();
