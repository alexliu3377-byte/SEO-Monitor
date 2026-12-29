-- 最新变更索引，无消费进度、无凭据。历史合格词直接从原表读。
begin;
create table if not exists public.agent_review_changes (
  keyword text primary key, stamp xid8 not null
);
alter table public.agent_review_changes enable row level security;
revoke all on public.agent_review_changes from public, anon, authenticated;
grant select on public.agent_review_changes to service_role;
drop policy if exists agent_review_service on public.agent_review_changes;
create policy agent_review_service on public.agent_review_changes for select to service_role using (true);
create index if not exists agent_review_changes_order on public.agent_review_changes(stamp,keyword);
create index if not exists agent_review_history on public.keyword_volume(content_category,keyword) where review_status='ok';

create or replace function public.agent_note_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- 搜索量变化不算变更：整批更新搜索量时会占满增量额度，历史词就轮不到了。搜索量上限由读取时过滤。
  if tg_op='UPDATE' and
     (old.keyword,old.review_status,old.review_at,old.content_category,old.content_subcategory,old.package_name)
     is not distinct from
     (new.keyword,new.review_status,new.review_at,new.content_category,new.content_subcategory,new.package_name)
  then return null; end if;
  if tg_op<>'INSERT' and old.review_status='ok' and (tg_op='DELETE' or old.keyword<>new.keyword) then
    insert into public.agent_review_changes values(old.keyword,pg_current_xact_id())
    on conflict(keyword) do update set stamp=excluded.stamp;
  end if;
  if tg_op<>'DELETE' and (new.review_status='ok' or old.review_status='ok') then
    insert into public.agent_review_changes values(new.keyword,pg_current_xact_id())
    on conflict(keyword) do update set stamp=excluded.stamp;
  end if;
  return null;
end $$;
revoke all on function public.agent_note_change() from public, anon, authenticated;
drop trigger if exists agent_note_change on public.keyword_volume;
create trigger agent_note_change after insert or update or delete on public.keyword_volume
for each row execute function public.agent_note_change();

-- 只读稳定快照。只消费最老在途事务之前的变化，慢事务后提交也不会被跳过。
-- 截止点、事务号原样作为字符串传递，游标排序及比较全部由同一数据库执行。
create or replace function public.agent_rotation_page(
  lane text, category text, enabled_categories text[], volume_limit bigint,
  pos text, boundary text, after_key text, page_size int
) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  fence xid8 := pg_snapshot_xmin(pg_current_snapshot());
  edge text := boundary;
  payload jsonb;
  n int := greatest(1,least(500,page_size));
begin
  if lane='history' then
    if edge is null then
      select keyword into edge from public.keyword_volume
      where review_status='ok' and content_category=category order by keyword desc limit 1;
    end if;
    select jsonb_agg(to_jsonb(r) order by r.keyword) into payload from (
      select keyword, content_category, content_subcategory, volume, package_name
      from public.keyword_volume
      where review_status='ok' and content_category=category
        and (volume_limit is null or volume<=volume_limit)
        and (after_key is null or keyword>after_key) and keyword<=edge
        and not exists(select 1 from public.agent_review_changes c
          where c.keyword=keyword_volume.keyword and c.stamp>=pos::xid8)
      order by keyword limit n+1
    ) r;
  elsif lane in ('fresh','withdraw') then
    edge:=least(fence,coalesce(boundary::xid8,fence))::text;
    select jsonb_agg(to_jsonb(r) order by r.stamp::xid8,r.keyword) into payload from (
      select c.stamp::text as stamp,c.keyword,v.content_category,v.content_subcategory,v.volume,v.package_name
      from public.agent_review_changes c left join public.keyword_volume v on v.keyword=c.keyword
      where c.stamp<edge::xid8 and c.stamp>=pos::xid8
        and (after_key is null or c.stamp>pos::xid8 or c.keyword>after_key)
        and case when lane='withdraw' then
          (v.review_status='ok' and v.content_category=any(enabled_categories)
            and (volume_limit is null or v.volume<=volume_limit)) is not true
          else v.review_status='ok' and v.content_category=category and (volume_limit is null or v.volume<=volume_limit) end
      order by c.stamp,c.keyword limit n+1
    ) r;
  else raise exception 'invalid lane'; end if;
  return jsonb_build_object('edge',edge,'rows',coalesce(payload,'[]'::jsonb));
end $$;
revoke all on function public.agent_rotation_page(text,text,text[],bigint,text,text,text,int) from public,anon,authenticated;
grant execute on function public.agent_rotation_page(text,text,text[],bigint,text,text,text,int) to service_role;
commit;