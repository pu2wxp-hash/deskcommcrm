select 'users' k, count(*)::text v from auth.users
union all select 'identities', count(*)::text from auth.identities
union all select 'identities custom:%', count(*)::text from auth.identities where provider like 'custom:%'
union all select 'flow_state com user_id', count(*)::text from auth.flow_state where user_id is not null
union all select 'B: identidades', string_agg(provider, ',' order by provider) from auth.identities where user_id = (select id from auth.users where email='b@exemplo.test')
union all select 'B: senha presente', (encrypted_password is not null and encrypted_password <> '')::text from auth.users where email='b@exemplo.test'
union all select 'B: raw_app_meta_data', raw_app_meta_data::text from auth.users where email='b@exemplo.test'
union all select 'B: raw_user_meta_data', raw_user_meta_data::text from auth.users where email='b@exemplo.test'
union all select 'B: updated_at', updated_at::text from auth.users where email='b@exemplo.test'
union all select 'pedidos (abertos/usados)', count(*) filter (where usado_em is null)::text || '/' || count(*) filter (where usado_em is not null)::text from public.pedidos_de_conexao_de_conta;
