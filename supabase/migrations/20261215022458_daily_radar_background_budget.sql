-- Historical rebuilds stay in the background worker and keep a finite limit.
-- Allow larger candidate sorts to finish without spilling as early.
alter function public.refresh_daily_radar_cache(date,text,text[],text[]) set work_mem to '32MB';
alter function public.refresh_daily_radar_cache(date,text,text[],text[]) set statement_timeout to '180s';
