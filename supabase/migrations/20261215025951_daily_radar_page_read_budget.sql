-- A seven-day ranking page can scan over 190,000 cached candidates.
-- Keep the database deadline below the task workspace route's 60-second limit.
alter function public.get_daily_radar_page(date,text,text,uuid,integer,integer,text,text,integer,integer,text,text,text)
  set statement_timeout to '35s';
