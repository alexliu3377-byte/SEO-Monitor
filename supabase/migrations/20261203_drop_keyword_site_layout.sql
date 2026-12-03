-- 去掉「词库补充」的补充站点（负责人 2026-12-03：功能重做，不再按站点补充，数据也不用留）。
-- 要在 20261203_word_review.sql 之后执行（那边先把「有问题」的词搬走）。删掉的数据不能恢复。
begin;
drop trigger if exists sync_keyword_layout_status on public.keyword_volume;
drop function if exists public.sync_keyword_layout_status();
drop index if exists public.idx_keyword_volume_layout_queue;
alter table public.keyword_volume drop constraint if exists keyword_volume_layout_status_check;
alter table public.keyword_volume
  drop column if exists layout_site_domains,
  drop column if exists layout_status,
  drop column if exists layout_issue_note,
  drop column if exists layout_updated_by,
  drop column if exists layout_updated_at;
commit;
