-- Calendar addresses are now stored encrypted by the app, so the host name is kept on its own for display.
alter table public.calendar_feeds add column if not exists host text;
update public.calendar_feeds set host = substring(url from '^https?://([^/:?#]+)') where host is null and url like 'http%';
