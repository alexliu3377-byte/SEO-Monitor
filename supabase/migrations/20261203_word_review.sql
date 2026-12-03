-- 词库审核（负责人 2026-12-03）：原来的「词库补充」改成审核词能不能做。不再按站点补充。
-- 每个词一个审核状态：pending 待审核 / ok 能做（点「确认」，同时定下大类、小类）/ issue 有问题（写原因，有人再看能不能捞回来做）。
-- 能做的游戏 / 应用词由 /api/agent/reviewed-words 交给奇心 Agent（带排名词页面和竞品日收的文章链接）。
-- 只加字段、视图和索引；原来标「有问题」的词搬过来。重复执行安全。
begin;

alter table public.keyword_volume
  add column if not exists review_status text not null default 'pending',
  add column if not exists review_note text,
  add column if not exists review_by uuid references public.user_profiles(id) on delete set null,
  add column if not exists review_at timestamptz;

alter table public.keyword_volume drop constraint if exists keyword_volume_review_status_check;
alter table public.keyword_volume add constraint keyword_volume_review_status_check
  check (review_status in ('pending', 'ok', 'issue'));

create index if not exists idx_keyword_volume_review
  on public.keyword_volume (review_status, volume desc, keyword);
create index if not exists idx_keyword_volume_review_at
  on public.keyword_volume (review_at desc) where review_status = 'ok';

-- 原来在「词库补充」里标了有问题的词，搬到「有问题」。
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'keyword_volume' and column_name = 'layout_status') then
    execute $q$update public.keyword_volume
      set review_status = 'issue', review_note = coalesce(layout_issue_note, '组员标记有问题'),
          review_by = layout_updated_by, review_at = coalesce(layout_updated_at, now())
      where layout_status = 'issue' and review_status = 'pending'$q$;
  end if;
end $$;

-- 审核列表用：词 + 排名词链接数（keyword_rank_pages 只有已确认的游戏 / 应用词）。只给服务端（service_role）读。
create or replace view public.word_review_queue with (security_invoker = true) as
select kv.keyword, kv.volume, kv.content_category, kv.content_subcategory, kv.classification_status,
       kv.review_status, kv.review_note, kv.review_at,
       coalesce(kp.page_count, 0)::int as link_count
from public.keyword_volume kv
left join public.keyword_rank_pages kp on kp.keyword = kv.keyword;

revoke all on table public.word_review_queue from public, anon, authenticated;
grant select on table public.word_review_queue to service_role;

commit;
