-- Run once in the SQL editor of a NEW Supabase project made only for this app.
create extension if not exists pg_cron;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- What everybody can see.
create table public.shomer_requests (
  id uuid primary key default gen_random_uuid(),
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  address text check (char_length(address) <= 200),
  notes text check (char_length(notes) <= 300),
  until_removed boolean not null default false,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index on public.shomer_requests (expires_at);

-- Which device owns a dot. Never exposed.
create table private.request_owners (
  device_hash text primary key,
  request_id uuid not null unique references public.shomer_requests(id) on delete cascade
);
create table private.rate_log (
  key text not null,
  created_at timestamptz not null default now()
);
create index on private.rate_log (key, created_at);

alter table public.shomer_requests enable row level security;
alter table private.request_owners enable row level security;
alter table private.rate_log enable row level security;

revoke all on public.shomer_requests from anon, authenticated;
grant select on public.shomer_requests to anon, authenticated;
create policy "anyone can see active requests" on public.shomer_requests
  for select to anon, authenticated using (expires_at > now());

create function private.hash(v text) returns text
language sql immutable set search_path = '' as
$$ select encode(sha256(convert_to(v, 'UTF8')), 'hex') $$;

-- Seconds left is worked out here so a wrong phone clock can't hide a dot.
create function public.active_requests()
returns table (id uuid, lat double precision, lng double precision, seconds_left double precision, address text, notes text)
language sql stable security invoker set search_path = '' as $$
  select r.id, r.lat, r.lng, extract(epoch from r.expires_at - now())::double precision, r.address, r.notes
  from public.shomer_requests r where r.expires_at > now()
  order by r.created_at desc limit 1000
$$;

create function public.my_request(p_secret text)
returns table (id uuid, lat double precision, lng double precision, seconds_left double precision, address text, notes text, until_removed boolean)
language sql stable security definer set search_path = '' as $$
  select r.id, r.lat, r.lng, extract(epoch from r.expires_at - now())::double precision, r.address, r.notes, r.until_removed
  from public.shomer_requests r
  join private.request_owners o on o.request_id = r.id
  where o.device_hash = private.hash(p_secret) and r.expires_at > now()
$$;

-- p_minutes: 15, 30, 60, 120, or null for "I'll come back to remove it" (12-hour backstop).
create function public.place_request(p_secret text, p_lat double precision, p_lng double precision, p_minutes int default null,
  p_address text default null, p_notes text default null)
returns table (id uuid, lat double precision, lng double precision, seconds_left double precision, address text, notes text, until_removed boolean)
language plpgsql volatile security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_device text := private.hash(p_secret);
  v_headers json := nullif(current_setting('request.headers', true), '')::json;
  v_ip text := coalesce(v_headers->>'cf-connecting-ip', split_part(v_headers->>'x-forwarded-for', ',', 1));
  v_ip_key text := 'ip:' || private.hash(v_ip);
  v_id uuid;
begin
  if p_secret is null or length(p_secret) < 32 or length(p_secret) > 100 then
    raise exception 'invalid device';
  end if;
  if p_minutes is not null and p_minutes not in (15, 30, 60, 120) then
    raise exception 'invalid duration';
  end if;

  -- One at a time per device, so double taps can't make two dots.
  perform pg_advisory_xact_lock(hashtextextended(v_device, 0));

  if (select count(*) from private.rate_log l where l.key = v_device and l.created_at > now() - interval '1 hour') >= 10
     or (select count(*) from private.rate_log l where l.key = v_ip_key and l.created_at > now() - interval '1 hour') >= 30 then
    raise exception 'too many requests';
  end if;
  insert into private.rate_log (key) values (v_device);
  if v_ip_key is not null then insert into private.rate_log (key) values (v_ip_key); end if;

  delete from public.shomer_requests r using private.request_owners o
    where o.request_id = r.id and o.device_hash = v_device;

  insert into public.shomer_requests (lat, lng, address, notes, until_removed, expires_at)
    values (p_lat, p_lng, nullif(btrim(p_address), ''), nullif(btrim(p_notes), ''), p_minutes is null, now() + coalesce(make_interval(mins => p_minutes), interval '12 hours'))
    returning shomer_requests.id into v_id;
  insert into private.request_owners (device_hash, request_id) values (v_device, v_id);

  return query select * from public.my_request(p_secret);
end $$;

create function public.remove_request(p_secret text) returns void
language sql volatile security definer set search_path = '' as $$
  delete from public.shomer_requests r using private.request_owners o
  where o.request_id = r.id and o.device_hash = private.hash(p_secret)
$$;

create function private.clean_up() returns void
language sql volatile set search_path = '' as $$
  delete from public.shomer_requests where expires_at <= now();
  delete from private.rate_log where created_at < now() - interval '1 hour';
$$;

revoke execute on all functions in schema private from public, anon, authenticated;
revoke execute on function public.active_requests(), public.my_request(text),
  public.place_request(text, double precision, double precision, int, text, text), public.remove_request(text) from public;
grant execute on function public.active_requests(), public.my_request(text),
  public.place_request(text, double precision, double precision, int, text, text), public.remove_request(text) to anon, authenticated;

select cron.schedule('remove-expired-requests', '* * * * *', 'select private.clean_up()');
alter publication supabase_realtime add table public.shomer_requests;
