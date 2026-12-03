-- Subscriptions: binding period, owner, 14-day reminders and a yearly review.
-- Wishes: priority and Prisjakt price history, so a "good price" is measured against the usual price.

alter table public.subscriptions
  add column if not exists binding_until date,
  add column if not exists owner_id uuid references public.profiles on delete set null,
  add column if not exists binding_task_id uuid references public.tasks on delete set null;

alter table public.household_settings
  add column if not exists review_task_id uuid references public.tasks on delete set null;

alter table public.wishes
  add column if not exists priority int not null default 2 check (priority between 1 and 3),
  -- From Prisjakt's price history (checked weekly): typical price and lowest price over the last 3 months.
  add column if not exists usual_price numeric(10, 2),
  add column if not exists lowest_90d numeric(10, 2),
  add column if not exists history_source text,
  add column if not exists history_checked_at timestamptz,
  add column if not exists deal_note text,
  add column if not exists alerted_at timestamptz;
