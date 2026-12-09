alter table public.keyword_volume add column if not exists package_name text;

create or replace view public.word_review_queue with (security_invoker = true) as
select kv.keyword, kv.volume, kv.content_category, kv.content_subcategory, kv.classification_status,
       kv.review_status, kv.review_note, kv.review_at,
       coalesce(kp.page_count, 0)::int as link_count, kv.package_name
from public.keyword_volume kv
left join public.keyword_rank_pages kp on kp.keyword = kv.keyword;

create or replace function public.submit_pending_word_review(p_items jsonb, p_note text, p_user_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  affected integer;
begin
  if jsonb_array_length(p_items) not between 1 and 100 or p_user_id is null then
    raise exception 'Invalid review batch' using errcode = '22023';
  end if;

  update public.keyword_volume as word
  set review_status = item.decision,
      review_note = case when item.decision = 'issue' then coalesce(nullif(left(p_note, 200), ''), '审核标记有问题') end,
      package_name = case when item.package_name is null then word.package_name else nullif(trim(item.package_name), '') end,
      review_by = p_user_id,
      review_at = now(),
      content_category = case when item.decision = 'ok' then item.category else word.content_category end,
      content_subcategory = case when item.decision = 'ok' then nullif(item.subcategory, '') else word.content_subcategory end,
      classification_status = case when item.decision = 'ok' then 'confirmed' else word.classification_status end,
      classification_source = case when item.decision = 'ok' then 'manual' else word.classification_source end,
      classification_confidence = case when item.decision = 'ok' then 1 else word.classification_confidence end,
      classification_reason = case when item.decision = 'ok' then '人工审核' else word.classification_reason end,
      reviewed_at = case when item.decision = 'ok' then now() else word.reviewed_at end
  from jsonb_to_recordset(p_items) as item(keyword text, decision text, category text, subcategory text, package_name text)
  where word.keyword = item.keyword
    and word.review_status = 'pending'
    and item.decision in ('ok', 'issue');

  get diagnostics affected = row_count;
  if affected <> jsonb_array_length(p_items) then
    raise exception 'Review batch changed before submission' using errcode = '40001';
  end if;
end;
$$;

revoke execute on function public.submit_pending_word_review(jsonb, text, uuid) from public, anon, authenticated;
grant execute on function public.submit_pending_word_review(jsonb, text, uuid) to service_role;
