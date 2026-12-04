-- Update 5: tracking numbers and a public tracking page for every API delivery,
-- and the client portal where API customers sign in and make their own API keys.
-- Paste into Supabase > SQL Editor > Run. Safe to run more than once. Run update-4-gemsli.sql first.

-- ---------- Tracking numbers ----------

-- "SX" + 12 random letters/numbers (no 0/O, 1/I/L), e.g. SX7KQ4M9TZ2HAB.
-- About 59 random bits: nobody can guess another customer's number.
create or replace function new_tracking_number() returns text language plpgsql volatile as $$
declare
  chars constant text := '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  u bytea := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
  -- bytes of a random uuid that are fully random (6 and 8 carry the version and variant)
  pos constant int[] := array[0,1,2,3,4,5,7,9,10,11,12,13];
  out text := 'SX';
  p int;
begin
  foreach p in array pos loop
    out := out || substr(chars, (get_byte(u, p) % 31) + 1, 1);
  end loop;
  return out;
end $$;

alter table shipments add column if not exists tracking_number text;
update shipments set tracking_number = new_tracking_number() where tracking_number is null;
alter table shipments alter column tracking_number set default new_tracking_number();
alter table shipments alter column tracking_number set not null;
create unique index if not exists shipments_tracking_idx on shipments(tracking_number);

-- ---------- API customers (Gemsli and any later ones) ----------

create table if not exists api_clients (
  id uuid primary key default gen_random_uuid(),
  name text not null,                              -- shown on labels and the tracking page
  contact_id uuid not null unique references contacts(id) on delete cascade,
  login_emails text[] not null default '{}',       -- lower case; these can sign in to the client portal
  pickup_address text,
  webhook_url text,                                -- set by the customer in the portal
  webhook_secret text,
  uses_env_settings boolean not null default false, -- the first customer (Gemsli) can still use GEMSLI_* settings in Vercel
  created_at timestamptz not null default now()
);

-- Keys customers make for themselves. Only a hash is kept; the key is shown once.
create table if not exists api_keys (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references api_clients(id) on delete cascade,
  label text,
  prefix text not null,                            -- first characters, to tell keys apart
  key_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists api_keys_client_idx on api_keys(client_id);

-- Sign-in codes emailed to the portal (only a hash is kept)
create table if not exists portal_codes (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  code_hash text not null,
  attempts int not null default 0,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists portal_codes_email_idx on portal_codes(email, created_at);

-- Which customer each status update goes to
alter table webhook_events add column if not exists client_id uuid references api_clients(id) on delete cascade;

do $$
declare t text;
begin
  -- api_clients: the driver app manages customers. api_keys / portal_codes: server only (no policy = no access from the browser).
  foreach t in array array['api_clients','api_keys','portal_codes']
  loop
    execute format('alter table %I enable row level security', t);
  end loop;
  drop policy if exists "signed in" on api_clients;
  create policy "signed in" on api_clients for all to authenticated using (true) with check (true);
end $$;
