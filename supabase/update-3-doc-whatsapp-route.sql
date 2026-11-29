-- Update 3: text without photo, Google Doc jobs, WhatsApp jobs, route sorting.
-- Paste into Supabase > SQL Editor > Run. Safe to run more than once.

-- Jobs can now come from a Google Doc or WhatsApp
alter table jobs drop constraint if exists jobs_source_check;
alter table jobs add constraint jobs_source_check check (source in ('manual','voice','import','gdoc','whatsapp'));

-- "Delivered" text sent without a photo is recorded on the stop
alter table stops add column if not exists text_status text;
alter table stops add column if not exists text_to text;
alter table stops add column if not exists text_error text;
alter table stops add column if not exists texted_at timestamptz;

-- A customer who sends jobs through a Google Doc
create table if not exists doc_sources (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references contacts(id) on delete cascade,
  doc_id text not null,
  title text,
  enabled boolean not null default true,
  last_revision text,
  pending jsonb,              -- new lines waiting until the office stops typing
  last_checked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  unique (customer_id, doc_id)
);

-- Every line of the doc the app has already looked at, and the job it became
create table if not exists doc_lines (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references doc_sources(id) on delete cascade,
  line_key text not null,     -- the line's text plus which copy of it (#1, #2…)
  text text not null,
  job_id uuid references jobs(id) on delete set null,
  struck boolean not null default false,
  created_at timestamptz not null default now(),
  unique (source_id, line_key)
);
create index if not exists doc_lines_job_idx on doc_lines(job_id);

-- Map positions of addresses (used to sort stops when there is no Google key)
create table if not exists geo_cache (
  q text primary key,
  lat double precision,
  lng double precision,
  created_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['doc_sources','doc_lines','geo_cache']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists "signed in" on %I', t);
    execute format('create policy "signed in" on %I for all to authenticated using (true) with check (true)', t);
  end loop;
end $$;
