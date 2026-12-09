-- Update 6: API customers can hold boxes (pickup day before delivery day, $3 per box per extra day),
-- change deliveries until the driver starts that area's route, and cancel until midnight before pickup day.
-- The driver gets a pop-up for every change or cancel.
-- Paste into Supabase > SQL Editor > Run. Safe to run more than once. Run update-4 and update-5 first.

-- ---------- Pickup day and holding fee ----------

-- The day the driver picks the boxes up. Same as delivery_date unless the customer asks to hold them.
alter table shipments add column if not exists pickup_date date;
update shipments set pickup_date = delivery_date where pickup_date is null;
alter table shipments alter column pickup_date set not null;

-- Holding fee for the extra days (boxes x days x rate). Added to the job price on top of price.
alter table shipments add column if not exists hold_fee numeric(10,2) not null default 0;
-- Last time the customer changed it through the API
alter table shipments add column if not exists changed_at timestamptz;

-- A drop-off delivered on a later day than its job (boxes picked up earlier and held).
-- Empty means the job's own day.
alter table stops add column if not exists deliver_on date;
create index if not exists stops_deliver_on_idx on stops(deliver_on) where deliver_on is not null;

-- ---------- Route locks ----------

-- Made when the driver taps "Get route" for an area. From then on, customers can't change
-- or move deliveries in that area on that day through the API.
create table if not exists route_locks (
  day date not null,
  area text not null,
  locked_at timestamptz not null default now(),
  primary key (day, area)
);

-- ---------- Pop-ups for the driver ----------

create table if not exists driver_alerts (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('changed','cancelled')),
  title text not null,
  body text not null,
  job_id uuid references jobs(id) on delete cascade,
  stop_id uuid,
  created_at timestamptz not null default now(),
  seen_at timestamptz
);
create index if not exists driver_alerts_unseen_idx on driver_alerts(created_at) where seen_at is null;

do $$
declare t text;
begin
  foreach t in array array['route_locks','driver_alerts']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists "signed in" on %I', t);
    execute format('create policy "signed in" on %I for all to authenticated using (true) with check (true)', t);
  end loop;
end $$;
