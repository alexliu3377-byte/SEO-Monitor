-- Batch ranking signals by site to bound each scheduled transaction.
create or replace function public.refresh_keyword_signal_rollup_batch(p_date date, p_site_ids uuid[])
returns void
language sql
set search_path = public, pg_temp
set statement_timeout = '60s'
set plan_cache_mode = force_custom_plan
as $$
  insert into keyword_signal_rollup as current_signal
    (site_id, keyword, type, recent_dates, first_seen, last_seen, max_volume, source, latest_url,
      latest_title, latest_rank_position, latest_prev_rank)
  select site_id, keyword, type, array[p_date], p_date, p_date,
    max(volume), max(source), max(url), max(title), max(rank_position), max(prev_rank)
  from (
    select site_id, keyword, type, volume, 'rank_changes' as source,
      null::text as url, null::text as title, null::int as rank_position, null::int as prev_rank
    from rank_changes
    where stat_date = p_date and site_id = any(p_site_ids)
    union all
    select site_id, keyword, type, volume, 'site_keyword_ranks', url, title, rank_position, prev_rank
    from site_keyword_ranks
    where stat_date = p_date and site_id = any(p_site_ids) and platform = 'mobile'
  ) combined
  group by site_id, keyword, type
  order by site_id, keyword, type
  on conflict (site_id, keyword, type) do update set
    recent_dates = array(
      select distinct d from unnest(current_signal.recent_dates || array[p_date]) d
      where d > greatest(current_signal.last_seen, p_date) - 30 order by d
    ),
    first_seen = least(current_signal.first_seen, p_date),
    last_seen = greatest(current_signal.last_seen, p_date),
    max_volume = greatest(current_signal.max_volume, excluded.max_volume),
    source = case when p_date >= current_signal.last_seen then excluded.source else current_signal.source end,
    latest_url = coalesce(case when p_date >= current_signal.last_seen then excluded.latest_url end, current_signal.latest_url),
    latest_title = coalesce(case when p_date >= current_signal.last_seen then excluded.latest_title end, current_signal.latest_title),
    latest_rank_position = coalesce(case when p_date >= current_signal.last_seen then excluded.latest_rank_position end, current_signal.latest_rank_position),
    latest_prev_rank = coalesce(case when p_date >= current_signal.last_seen then excluded.latest_prev_rank end, current_signal.latest_prev_rank)
  where p_date > current_signal.last_seen
    or p_date < current_signal.first_seen
    or (p_date > current_signal.last_seen - 30 and not p_date = any(current_signal.recent_dates))
    or excluded.max_volume > current_signal.max_volume
    or (p_date >= current_signal.last_seen and
      row(excluded.source, coalesce(excluded.latest_url, current_signal.latest_url),
        coalesce(excluded.latest_title, current_signal.latest_title),
        coalesce(excluded.latest_rank_position, current_signal.latest_rank_position),
        coalesce(excluded.latest_prev_rank, current_signal.latest_prev_rank))
      is distinct from row(current_signal.source, current_signal.latest_url, current_signal.latest_title,
        current_signal.latest_rank_position, current_signal.latest_prev_rank))
$$;

revoke execute on function public.refresh_keyword_signal_rollup_batch(date, uuid[]) from public, anon, authenticated;
grant execute on function public.refresh_keyword_signal_rollup_batch(date, uuid[]) to service_role;

-- Recent dates may be absent from table statistics while a crawl is writing.
-- Use a window pass for streaks and group known prefixes without a second join.
CREATE OR REPLACE FUNCTION public.refresh_daily_radar_cache(p_date date, p_scope text, p_rank_domains text[] DEFAULT '{}'::text[], p_new_domains text[] DEFAULT '{}'::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '120s'
 SET jit TO 'off'
 SET work_mem TO '16MB'
 SET enable_nestloop TO 'on'
AS $function$
declare result jsonb;
begin
  if p_date < (now() at time zone 'Asia/Kuala_Lumpur')::date-6
    or p_date > (now() at time zone 'Asia/Kuala_Lumpur')::date or coalesce(p_scope,'')='' then
    raise exception 'Invalid daily radar date/scope';
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('radar:'||p_scope||':'||p_date::text,0)) then
    raise exception 'Daily radar is already rebuilding';
  end if;
  with new_sites as materialized (
    select id,domain from sites where coalesce(cardinality(p_new_domains),0)=0
      or lower(regexp_replace(domain,'^www\.','','i'))=any(p_new_domains)
  ), raw_history as materialized (
    select r.keyword,r.site_id,s.domain,r.content_date
    from raw_keywords r join new_sites s on s.id=r.site_id
    where r.content_date between p_date-30 and p_date
  ), new_daily as (
    select keyword,count(*) as count,count(distinct site_id) as site_count,
      array_agg(distinct domain order by domain) as sites
    from raw_history where content_date=p_date group by keyword
    having count(distinct site_id)>=case when coalesce(cardinality(p_new_domains),0)=0 then 2 else 1 end
  ), first_dates as (
    select keyword,min(content_date) as first_date from raw_history group by keyword
  ), new_words as materialized (
    select n.*,f.first_date from new_daily n join first_dates f using(keyword)
  ), rank_sites as materialized (
    select id,domain from sites where coalesce(cardinality(p_rank_domains),0)=0
      or lower(regexp_replace(domain,'^www\.','','i'))=any(p_rank_domains)
  ), daily_ranks as materialized (
    select keyword,site_id,max(volume) as volume from (
      select r.keyword,r.site_id,r.volume from rank_changes r join rank_sites s on s.id=r.site_id
      where r.stat_date=p_date and r.type='rankup'
      union all
      select r.keyword,r.site_id,r.volume from site_keyword_ranks r join rank_sites s on s.id=r.site_id
      where r.stat_date=p_date and r.type='rankup'
    ) r group by keyword,site_id
  ), rank_context as materialized (
    select r.*,s.domain, array(select distinct d from unnest(coalesce(k.recent_dates,'{}'::date[])||array[p_date]) d
      where d between p_date-30 and p_date order by d) as dates
    from daily_ranks r join rank_sites s on s.id=r.site_id
    left join lateral (
      select recent_dates from keyword_signal_rollup k
      where k.site_id=r.site_id and k.keyword=r.keyword and k.type='rankup'
      limit 1
    ) k on true
  ), rank_words as materialized (
    select keyword,count(distinct site_id) as site_count,max(volume) as volume,
      array_agg(distinct domain order by domain) as sites,min(dates[1]) as first_date,
      max(cardinality(dates)) as rank_days from rank_context group by keyword
  ), streak_candidates as (
    select r.*, (select count(*) from (
      select d,row_number() over(order by d desc) as position from unnest(r.dates) d
    ) consecutive where p_date-d=position-1) as streak
    from rank_context r
  ), streak_words as (
    select * from (
      select r.*, min(domain) over (partition by keyword) as first_domain,
        max(domain) over (partition by keyword) as last_domain
      from streak_candidates r where streak>=2
    ) single_site
    where first_domain=last_domain
  ), unique_kws as materialized (select distinct keyword from raw_history),
  dated_kws as materialized (select distinct keyword from raw_history where content_date=p_date),
  dated_bases as materialized (
    -- A dated word matches its own full length as well as any known shorter prefix.
    select distinct left(k.keyword,min(span.n)) as base
    from dated_kws k cross join lateral generate_series(1,length(k.keyword)) span(n)
    join unique_kws b on b.keyword=left(k.keyword,span.n)
    group by k.keyword
  ), base_lengths as materialized (
    select distinct length(base) as n from dated_bases where base <> ''
  ), keyword_base as (
    -- Each selected base is already the shortest known prefix of a dated
    -- word. No known shorter prefix can own a historical member of that base.
    select k.keyword,b.base
    from unique_kws k join base_lengths l on l.n <= length(k.keyword)
    join dated_bases b on b.base=left(k.keyword,l.n)
  ), wordlib as (
    select b.base as keyword,count(distinct b.keyword) as long_tail_count,
      count(distinct h.domain) as site_count,array_agg(distinct h.domain order by h.domain) as sites
    from keyword_base b join raw_history h on h.keyword=b.keyword
    group by b.base having count(distinct b.keyword)>=2 and bool_or(h.content_date=p_date)
  ), volume_events as (
    select distinct on(keyword) keyword,volume,previous_volume,volume-previous_volume as change,
      baseline_volume,baseline_date,volume-baseline_volume as net_change,stat_date,true as historical_values_known
    from keyword_volume_observations where observed_date=p_date and previous_volume is not null
      and volume>previous_volume order by keyword,observed_at desc,id desc
  ), volume_words as (
    select * from volume_events
    union all
    -- A legacy known DATE remains useful, but its historical numerical values
    -- were not kept. Show current values explicitly; do not invent a delta.
    select v.keyword,v.volume,null::bigint,null::bigint,v.baseline_volume,v.baseline_date,
      v.net_volume_change,v.stat_date,false
    from keyword_volume v where v.last_volume_increase_date=p_date and v.net_volume_change>0
      and not exists(select 1 from volume_events e where e.keyword=v.keyword)
  ), volume_ranks as (
    select r.keyword,array_agg(distinct s.domain order by s.domain) as sites,
      case when bool_or(r.type='rankup') and bool_or(r.type='rankdown') then 'both'
        when bool_or(r.type='rankup') then 'up' else 'down' end as trend
    from (
      select keyword,site_id,type from rank_changes where stat_date=p_date and type in ('rankup','rankdown')
      union all
      select keyword,site_id,type from site_keyword_ranks where stat_date=p_date and type in ('rankup','rankdown')
    ) r join volume_words v on v.keyword=r.keyword join sites s on s.id=r.site_id
    group by r.keyword
  )
  select jsonb_build_object(
    'newWords',coalesce((select jsonb_agg(jsonb_build_object('keyword',keyword,'count',count,'siteCount',site_count,
      'sites',sites,'first_date',first_date,'last_date',p_date) order by count desc,keyword) from new_words),'[]'::jsonb),
    'rankWords',coalesce((select jsonb_agg(jsonb_build_object('keyword',keyword,'siteCount',site_count,'volume',volume,
      'sites',sites,'first_date',first_date,'last_date',p_date,'rankDays',rank_days) order by volume desc,keyword) from rank_words),'[]'::jsonb),
    'streakWords',coalesce((select jsonb_agg(jsonb_build_object('keyword',keyword,'domain',domain,'streak',streak,'volume',volume,
      'first_date',p_date-(streak::int-1),'last_date',p_date) order by streak desc,volume desc,keyword,domain) from streak_words),'[]'::jsonb),
    'cross',coalesce((select jsonb_agg(jsonb_build_object('keyword',n.keyword,'volume',r.volume,'first_date',least(n.first_date,r.first_date),
      'last_date',p_date,'newSites',n.sites,'rankSites',r.sites,'sites',array(select distinct unnest(n.sites||r.sites)),
      'dims',array['new','rank'],'siteCount',least(n.site_count,r.site_count))) from new_words n join rank_words r using(keyword)),'[]'::jsonb),
    'wordLib',coalesce((select jsonb_agg(jsonb_build_object('keyword',keyword,'long_tail_count',long_tail_count,'site_count',site_count,
      'sites',sites,'last_date',p_date) order by long_tail_count desc,keyword) from wordlib),'[]'::jsonb),
    'volumeRisingWords',coalesce((select jsonb_agg(jsonb_build_object('keyword',v.keyword,'volume',volume,'prevVolume',previous_volume,'change',change,
      'baselineVolume',baseline_volume,'baselineDate',baseline_date,'netChange',net_change,'last_date',p_date,'riseDate',p_date,
      'volumeDate',stat_date,'sites',coalesce(r.sites,'{}'::text[]),'rankTrend',r.trend,'historicalValuesKnown',historical_values_known)
      order by net_change desc nulls last,v.keyword) from volume_words v left join volume_ranks r using(keyword)),'[]'::jsonb)
  ) into result;
  insert into radar_daily_cache(data_date,scope_key,rank_domains,new_domains,payload,computed_at)
    values(p_date,p_scope,p_rank_domains,p_new_domains,result,now())
    on conflict(data_date,scope_key) do update set payload=excluded.payload,computed_at=excluded.computed_at,
      rank_domains=excluded.rank_domains,new_domains=excluded.new_domains;
  return jsonb_build_object('counts',(select jsonb_object_agg(key,jsonb_array_length(value)) from jsonb_each(result)));
end;
$function$;
