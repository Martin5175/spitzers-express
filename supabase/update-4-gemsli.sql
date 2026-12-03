-- Update 4: Gemsli sends deliveries through the API, box labels, box scanning, status updates to Gemsli.
-- Paste into Supabase > SQL Editor > Run. Safe to run more than once.

-- Jobs can now come from the API (Gemsli)
alter table jobs drop constraint if exists jobs_source_check;
alter table jobs add constraint jobs_source_check check (source in ('manual','voice','import','gdoc','whatsapp','api'));

-- One API job per customer per day: every Gemsli delivery for that day is a drop-off on it
create unique index if not exists jobs_api_day_idx on jobs(customer_id, job_date) where source = 'api';

-- One delivery Gemsli booked: one drop-off with one or more boxes
create table if not exists shipments (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references contacts(id) on delete set null,
  job_id uuid not null references jobs(id) on delete cascade,
  stop_id uuid references stops(id) on delete set null,
  reference text not null,              -- Gemsli's own order number
  delivery_date date not null,
  recipient_name text not null,
  recipient_phone text,
  address text not null,
  area text,
  instructions text,
  notes text,
  price numeric(10,2) not null default 0,
  box_count int not null check (box_count between 1 and 99),
  status text not null default 'scheduled' check (status in ('scheduled','picked_up','arriving_soon','delivered','cancelled')),
  arriving_soon_at timestamptz,
  picked_up_at timestamptz,
  delivered_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists shipments_ref_idx on shipments(customer_id, reference) where status <> 'cancelled';
create index if not exists shipments_job_idx on shipments(job_id);
create index if not exists shipments_stop_idx on shipments(stop_id);

-- Every box gets its own label. "number" is the big number on the label, counted per day (1, 2, 3 … for the whole day).
create table if not exists boxes (
  id uuid primary key default gen_random_uuid(),
  shipment_id uuid not null references shipments(id) on delete cascade,
  job_id uuid not null references jobs(id) on delete cascade,
  number int not null,
  box_of int not null,                  -- 1..box_count within its delivery ("box 2 of 4")
  code text not null unique,            -- in the label's QR code
  scanned_in_at timestamptz,            -- scanned at pickup
  scanned_out_at timestamptz,           -- scanned at delivery
  created_at timestamptz not null default now(),
  unique (job_id, number)
);
create index if not exists boxes_shipment_idx on boxes(shipment_id);

-- Status updates waiting to be sent to Gemsli's server (retried until they go through)
create table if not exists webhook_events (
  id uuid primary key default gen_random_uuid(),
  shipment_id uuid references shipments(id) on delete cascade,
  event text not null,
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending','sent','failed')),
  attempts int not null default 0,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists webhook_events_pending_idx on webhook_events(status, created_at);

do $$
declare t text;
begin
  foreach t in array array['shipments','boxes','webhook_events']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists "signed in" on %I', t);
    execute format('create policy "signed in" on %I for all to authenticated using (true) with check (true)', t);
  end loop;
end $$;
