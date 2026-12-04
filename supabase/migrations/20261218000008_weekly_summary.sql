-- Sunday evening: a summary of the coming week (dinners, tasks, evening plans, money so far this month).
alter table public.profiles add column if not exists weekly_summary_enabled boolean not null default true;
grant update (weekly_summary_enabled) on public.profiles to authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron')
     and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'weekly-summary';
    -- Sundays 17:00 and 18:00 UTC; the app only sends at 19 Oslo time (winter and summer time).
    perform cron.schedule('weekly-summary', '0 17,18 * * 0', $job$select public.ping_app('/api/cron/uke')$job$);
  end if;
end;
$$;
