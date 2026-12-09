begin;
create table public.agent_word_sources (
  id text primary key check (id ~ '^[a-z][a-z0-9_-]{0,63}$'),
  name text not null check (length(trim(name)) between 1 and 80),
  kind text not null check (kind in ('reviewed', 'ranked', 'api')),
  enabled boolean not null default false,
  priority integer not null default 1000 check (priority >= 0),
  endpoint text,
  bearer_env text check (bearer_env is null or bearer_env ~ '^AGENT_SOURCE_[A-Z0-9_]+$'),
  check ((kind = 'api' and id not in ('reviewed', 'ranked') and endpoint like 'https://%' and length(endpoint) <= 1000)
      or (kind in ('reviewed', 'ranked') and kind = id and endpoint is null and bearer_env is null))
);
alter table public.agent_word_sources enable row level security;
revoke all on public.agent_word_sources from public, anon, authenticated;
grant select, insert, update, delete on public.agent_word_sources to service_role;

with saved as (
  select coalesce((select value::jsonb from public.app_settings where key = 'agent_word_feed'), '{}'::jsonb) as config
), builtin(id, name, default_priority) as (
  values ('reviewed', '词库审核里能做的词', 1), ('ranked', '排名词', 2)
)
insert into public.agent_word_sources (id, name, kind, enabled, priority)
select builtin.id, builtin.name, builtin.id,
  coalesce((source.item->>'enabled')::boolean,
    coalesce(saved.config->>'words','reviewed') in (builtin.id, 'both')),
  coalesce(source.position::integer, builtin.default_priority)
from builtin cross join saved
left join lateral (
  select item, position
  from jsonb_array_elements(case when jsonb_typeof(saved.config->'sources') = 'array'
    then saved.config->'sources' else '[]'::jsonb end) with ordinality as x(item, position)
  where item->>'id' = builtin.id order by position limit 1
) source on true;

create function public.save_agent_word_feed(p_settings jsonb, p_sources jsonb, p_updated_at timestamptz)
returns void language plpgsql security invoker set search_path = ''
as $$
begin
  if p_sources is not null then
    lock table public.agent_word_sources in share row exclusive mode;
    if jsonb_array_length(p_sources) <> (select count(*) from public.agent_word_sources)
       or exists (
         select 1 from public.agent_word_sources s
         where not exists (select 1 from jsonb_array_elements(p_sources) item where item->>'id' = s.id)
       ) then
      raise exception 'Word sources changed; reload settings' using errcode = '40001';
    end if;
    update public.agent_word_sources s
    set priority = item.position::integer, enabled = (item.value->>'enabled')::boolean
    from jsonb_array_elements(p_sources) with ordinality as item(value, position)
    where s.id = item.value->>'id';
  end if;
  insert into public.app_settings(key, value, updated_at)
  values ('agent_word_feed', p_settings::text, p_updated_at)
  on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at;
end;
$$;
revoke all on function public.save_agent_word_feed(jsonb, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.save_agent_word_feed(jsonb, jsonb, timestamptz) to service_role;
commit;
