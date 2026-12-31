-- Update 3: only the general area is public. Exact details go to Shomrim who accept.
-- Run once in the SQL editor, after update-2.sql.
begin;

-- ---------- exact details move out of the public table ----------
create or replace function private.new_code() returns text
language sql volatile set search_path = '' as $$
  -- Ten characters, because the link now unlocks private details and must not be guessable.
  select string_agg(substr('abcdefghijkmnpqrstuvwxyz23456789', get_byte(u.b, i) % 32 + 1, 1), '')
  from (select uuid_send(gen_random_uuid()) as b) u, generate_series(0, 9) i
$$;

create table private.request_details (
  request_id uuid primary key references public.shomer_requests(id) on delete cascade,
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  address text check (char_length(address) <= 200),
  notes text check (char_length(notes) <= 300),
  code text not null unique default private.new_code(),
  has_photo boolean not null default false
);
alter table private.request_details enable row level security;
-- New codes, because the old ones were public.
insert into private.request_details (request_id, lat, lng, address, notes, has_photo)
  select id, lat, lng, address, notes, has_photo from public.shomer_requests;

-- The centre of a fixed square about 400 m wide. The same place always gives the same answer,
-- so asking again and again can't be averaged out to find the exact spot.
create function private.area(p_lat double precision, p_lng double precision, out lat double precision, out lng double precision)
language plpgsql immutable set search_path = '' as $$
declare v_step double precision;
begin
  lat := least(greatest((floor(p_lat / 0.0036) + 0.5) * 0.0036, -90), 90);
  v_step := 0.0036 / greatest(cos(radians(lat)), 0.01);
  lng := least(greatest((floor(p_lng / v_step) + 0.5) * v_step, -180), 180);
end $$;

-- From here on, lat and lng in the public table are only the middle of the area.
update public.shomer_requests r set (lat, lng) = (select a.lat, a.lng from private.area(r.lat, r.lng) a);
alter table public.shomer_requests
  drop column address, drop column notes, drop column code, drop column has_photo,
  add column shomrim int not null default 0, -- how many have accepted
  add column rev int not null default 0;     -- goes up when anything changes, so the people involved look again

-- ---------- people who accept ----------
create table private.shomrim (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.shomer_requests(id) on delete cascade,
  device_hash text not null,
  name text not null check (char_length(name) between 1 and 40),
  state text not null default 'accepted' check (state in ('accepted', 'removed')), -- removed by the person asking
  created_at timestamptz not null default now(),
  unique (request_id, device_hash)
);
create index on private.shomrim (device_hash);
alter table private.shomrim enable row level security;
create trigger refuse_banned before insert on private.shomrim
  for each row execute function private.refuse_banned();

-- ---------- notifications ----------
create table private.push_devices (
  device_hash text primary key,
  endpoint text not null check (char_length(endpoint) <= 1000 and endpoint ~
    '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)/'),
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth text not null check (auth ~ '^[A-Za-z0-9_-]{22}$'),
  updated_at timestamptz not null default now()
);
create table private.outbox (
  id bigint generated always as identity primary key,
  device_hash text not null,
  kind text not null check (kind in ('accepted', 'done')),
  created_at timestamptz not null default now()
);
alter table private.push_devices enable row level security;
alter table private.outbox enable row level security;

create function private.shomer_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_request uuid := coalesce(new.request_id, old.request_id);
begin
  update public.shomer_requests r set rev = r.rev + 1,
    shomrim = (select count(*) from private.shomrim s where s.request_id = v_request and s.state = 'accepted')
    where r.id = v_request;
  if tg_op = 'INSERT' then
    insert into private.outbox (device_hash, kind)
      select o.device_hash, 'accepted' from private.request_owners o
      join private.push_devices d on d.device_hash = o.device_hash where o.request_id = v_request;
  end if;
  return null;
end $$;
create trigger shomer_changed after insert or update or delete on private.shomrim
  for each row execute function private.shomer_changed();

-- However a request ends, every Shomer who accepted is told.
create function private.request_ended() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into private.outbox (device_hash, kind)
    select s.device_hash, 'done' from private.shomrim s
    join private.push_devices d on d.device_hash = s.device_hash
    where s.request_id = old.id and s.state = 'accepted';
  return old;
end $$;
create trigger request_ended before delete on public.shomer_requests
  for each row execute function private.request_ended();

create function public.save_push(p_secret text, p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_secret is null or length(p_secret) < 32 or length(p_secret) > 100 then raise exception 'invalid device'; end if;
  insert into private.push_devices (device_hash, endpoint, p256dh, auth)
    values (private.hash(p_secret), p_endpoint, p_p256dh, p_auth)
    on conflict (device_hash) do update set endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth, updated_at = now();
end $$;

-- Only the website's sender knows the key. This is just its fingerprint, which can't be turned back into it.
create function public.take_outbox(p_key text)
returns table (kind text, endpoint text, p256dh text, auth text)
language plpgsql volatile security definer set search_path = '' as $$
begin
  if private.hash(coalesce(p_key, '')) <> '8274f72c146b9e1d8a0d57f0e0a16176d51ca280e1562fd6429f1a5fc5e658ff' then raise exception 'not allowed'; end if;
  return query
    with taken as (
      delete from private.outbox o where o.id in
        (select x.id from private.outbox x order by x.id limit 40 for update skip locked)
      returning o.device_hash, o.kind, o.created_at)
    select t.kind, d.endpoint, d.p256dh, d.auth from taken t
    join private.push_devices d on d.device_hash = t.device_hash
    where t.created_at > now() - interval '30 minutes';
end $$;

-- ---------- what everybody can see ----------
drop function public.active_requests();
create function public.active_requests()
returns table (id uuid, lat double precision, lng double precision, seconds_left double precision, shomrim int, rev int)
language sql stable security invoker set search_path = '' as $$
  select r.id, r.lat, r.lng, extract(epoch from r.expires_at - now())::double precision, r.shomrim, r.rev
  from public.shomer_requests r where r.expires_at > now()
  order by r.created_at desc limit 1000
$$;

-- ---------- the person asking ----------
create or replace function public.my_request(p_secret text)
returns table (id uuid, lat double precision, lng double precision, seconds_left double precision, address text, notes text, code text, has_photo boolean, until_removed boolean)
language sql stable security definer set search_path = '' as $$
  select r.id, d.lat, d.lng, extract(epoch from r.expires_at - now())::double precision, d.address, d.notes, d.code, d.has_photo, r.until_removed
  from public.shomer_requests r
  join private.request_details d on d.request_id = r.id
  join private.request_owners o on o.request_id = r.id
  where o.device_hash = private.hash(p_secret) and r.expires_at > now()
$$;

create or replace function public.place_request(p_secret text, p_lat double precision, p_lng double precision, p_minutes int default null,
  p_address text default null, p_notes text default null, p_photo text default null)
returns table (id uuid, lat double precision, lng double precision, seconds_left double precision, address text, notes text, code text, has_photo boolean, until_removed boolean)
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
  if coalesce(p_notes, '') !~ '\S' then
    raise exception 'notes required';
  end if;

  -- One at a time per device, so double taps can't make two requests.
  perform pg_advisory_xact_lock(hashtextextended(v_device, 0));

  if (select count(*) from private.rate_log l where l.key = v_device and l.created_at > now() - interval '1 hour') >= 10
     or (select count(*) from private.rate_log l where l.key = v_ip_key and l.created_at > now() - interval '1 hour') >= 30 then
    raise exception 'too many requests';
  end if;
  insert into private.rate_log (key) values (v_device);
  if v_ip_key is not null then insert into private.rate_log (key) values (v_ip_key); end if;

  delete from public.shomer_requests r using private.request_owners o
    where o.request_id = r.id and o.device_hash = v_device;

  insert into public.shomer_requests (lat, lng, until_removed, expires_at)
    select a.lat, a.lng, p_minutes is null, now() + coalesce(make_interval(mins => p_minutes), interval '12 hours')
    from private.area(p_lat, p_lng) a
    returning shomer_requests.id into v_id;
  insert into private.request_details (request_id, lat, lng, address, notes, has_photo)
    values (v_id, p_lat, p_lng, nullif(btrim(p_address), ''), btrim(p_notes), p_photo is not null);
  insert into private.request_owners (device_hash, request_id) values (v_device, v_id);
  if p_photo is not null then
    insert into private.request_photos (request_id, jpeg) values (v_id, decode(p_photo, 'base64'));
  end if;

  return query select * from public.my_request(p_secret);
end $$;

create function public.my_helpers(p_secret text) returns table (id uuid, name text)
language sql stable security definer set search_path = '' as $$
  select s.id, s.name from private.shomrim s
  join private.request_owners o on o.request_id = s.request_id
  where o.device_hash = private.hash(p_secret) and s.state = 'accepted'
  order by s.created_at
$$;

create function public.remove_helper(p_secret text, p_helper uuid) returns void
language sql volatile security definer set search_path = '' as $$
  update private.shomrim s set state = 'removed' from private.request_owners o
  where s.id = p_helper and o.request_id = s.request_id and o.device_hash = private.hash(p_secret)
$$;

-- Removes someone, stops them accepting your requests again, and reports them.
create function public.report_helper(p_secret text, p_helper uuid, p_reason text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v_device text := private.hash(p_secret); v_helper private.shomrim;
begin
  select s.* into v_helper from private.shomrim s join private.request_owners o on o.request_id = s.request_id
    where s.id = p_helper and o.device_hash = v_device;
  if v_helper.id is null then return; end if;
  update private.shomrim set state = 'removed' where id = p_helper;
  insert into private.blocks (blocker, blocked) values (v_device, v_helper.device_hash) on conflict do nothing;
  insert into private.reports (reason, code, notes, has_photo, request_id, poster, reporter)
    select p_reason, d.code, 'Accepted as Shomer: ' || v_helper.name, false, p_helper, v_helper.device_hash, v_device
    from private.request_details d where d.request_id = v_helper.request_id
    on conflict do nothing;
end $$;

-- ---------- the Shomer ----------
create function public.accept_shmira(p_secret text, p_id uuid, p_name text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_device text := private.hash(p_secret);
  v_headers json := nullif(current_setting('request.headers', true), '')::json;
  v_ip_key text := 'accept-ip:' || private.hash(coalesce(v_headers->>'cf-connecting-ip', split_part(v_headers->>'x-forwarded-for', ',', 1)));
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_owner text;
begin
  if p_secret is null or length(p_secret) < 32 or length(p_secret) > 100 then raise exception 'invalid device'; end if;
  if v_name = '' then raise exception 'name required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('accept:' || v_device, 0));
  if (select count(*) from private.rate_log l where l.key = 'accept:' || v_device and l.created_at > now() - interval '1 hour') >= 6 -- low, so nobody can collect addresses by accepting everything
     or (select count(*) from private.rate_log l where l.key = v_ip_key and l.created_at > now() - interval '1 hour') >= 30 then
    raise exception 'too many requests';
  end if;
  insert into private.rate_log (key) values ('accept:' || v_device);
  if v_ip_key is not null then insert into private.rate_log (key) values (v_ip_key); end if;

  select o.device_hash into v_owner from private.request_owners o join public.shomer_requests r on r.id = o.request_id
    where r.id = p_id and r.expires_at > now();
  if v_owner is null or v_owner = v_device
     or exists (select 1 from private.blocks b where b.blocker = v_owner and b.blocked = v_device)
     or (select count(*) from private.shomrim s where s.request_id = p_id and s.state = 'accepted') >= 30 then
    raise exception 'not available';
  end if;
  insert into private.shomrim (request_id, device_hash, name) values (p_id, v_device, v_name)
    on conflict (request_id, device_hash) do nothing; -- someone removed can't come back
end $$;

create function public.leave_shmira(p_secret text, p_id uuid) returns void
language sql volatile security definer set search_path = '' as $$
  delete from private.shomrim s where s.request_id = p_id and s.device_hash = private.hash(p_secret) and s.state = 'accepted'
$$;

-- Exact details are left out for anyone who has been removed.
create function public.my_shmiras(p_secret text)
returns table (id uuid, state text, seconds_left double precision, lat double precision, lng double precision, address text, notes text, has_photo boolean)
language sql stable security definer set search_path = '' as $$
  select r.id, s.state, extract(epoch from r.expires_at - now())::double precision, d.lat, d.lng, d.address, d.notes, coalesce(d.has_photo, false)
  from private.shomrim s
  join public.shomer_requests r on r.id = s.request_id
  left join private.request_details d on d.request_id = r.id and s.state = 'accepted'
  where s.device_hash = private.hash(p_secret) and r.expires_at > now()
$$;

-- ---------- links and photos ----------
create function public.open_link(p_code text)
returns table (id uuid, seconds_left double precision, lat double precision, lng double precision, address text, notes text, has_photo boolean)
language sql stable security definer set search_path = '' as $$
  select r.id, extract(epoch from r.expires_at - now())::double precision, d.lat, d.lng, d.address, d.notes, d.has_photo
  from private.request_details d join public.shomer_requests r on r.id = d.request_id
  where d.code = p_code and r.expires_at > now()
$$;

drop function public.request_photo(uuid);
create function public.request_photo(p_id uuid, p_secret text default null, p_code text default null) returns text
language sql stable security definer set search_path = '' as $$
  select replace(encode(p.jpeg, 'base64'), chr(10), '')
  from private.request_photos p
  join public.shomer_requests r on r.id = p.request_id
  join private.request_details d on d.request_id = r.id
  where r.id = p_id and r.expires_at > now() and (
    d.code = p_code
    or exists (select 1 from private.request_owners o where o.request_id = r.id and o.device_hash = private.hash(p_secret))
    or exists (select 1 from private.shomrim s where s.request_id = r.id and s.state = 'accepted' and s.device_hash = private.hash(p_secret)))
$$;

-- ---------- reporting and cleaning up ----------
create or replace function public.block_poster(p_secret text, p_id uuid, p_reason text default null) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_device text := private.hash(p_secret);
  v_key text := 'block:' || v_device;
  v_poster text;
begin
  if p_secret is null or length(p_secret) < 32 or length(p_secret) > 100 then
    raise exception 'invalid device';
  end if;
  if (select count(*) from private.rate_log l where l.key = v_key and l.created_at > now() - interval '1 hour') >= 20 then
    raise exception 'too many requests';
  end if;
  insert into private.rate_log (key) values (v_key);

  select o.device_hash into v_poster from private.request_owners o where o.request_id = p_id;
  if v_poster is null or v_poster = v_device then return; end if;

  insert into private.blocks (blocker, blocked) values (v_device, v_poster) on conflict do nothing;
  delete from private.shomrim s where s.request_id = p_id and s.device_hash = v_device and s.state = 'accepted';
  if p_reason is not null then
    insert into private.reports (reason, code, address, notes, has_photo, request_id, poster, reporter)
      select p_reason, d.code, d.address, d.notes, d.has_photo, d.request_id, v_poster, v_device
      from private.request_details d where d.request_id = p_id
      on conflict do nothing;
  end if;
end $$;

create or replace function private.ban(p_report bigint) returns text
language plpgsql volatile set search_path = '' as $$
declare v_poster text;
begin
  select poster into v_poster from private.reports where id = p_report;
  if v_poster is null then return 'No report with that number'; end if;
  insert into private.banned (device_hash) values (v_poster) on conflict do nothing;
  delete from public.shomer_requests r using private.request_owners o
    where o.request_id = r.id and o.device_hash = v_poster;
  update private.shomrim set state = 'removed' where device_hash = v_poster;
  return 'Removed and banned';
end $$;

create or replace function private.clean_up() returns void
language sql volatile set search_path = '' as $$
  delete from public.shomer_requests where expires_at <= now();
  delete from private.rate_log where created_at < now() - interval '1 hour';
  delete from private.reports where created_at < now() - interval '30 days';
  delete from private.blocks where created_at < now() - interval '1 year';
  delete from private.outbox where created_at < now() - interval '1 hour';
  delete from private.push_devices where updated_at < now() - interval '90 days';
$$;

revoke all on all tables in schema private from public, anon, authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
do $$
declare f regprocedure;
begin
  foreach f in array array[
    'public.active_requests()', 'public.my_helpers(text)', 'public.remove_helper(text,uuid)',
    'public.report_helper(text,uuid,text)', 'public.accept_shmira(text,uuid,text)', 'public.leave_shmira(text,uuid)',
    'public.my_shmiras(text)', 'public.open_link(text)', 'public.request_photo(uuid,text,text)',
    'public.save_push(text,text,text,text)', 'public.take_outbox(text)']::regprocedure[]
  loop
    execute format('revoke execute on function %s from public', f);
    execute format('grant execute on function %s to anon, authenticated', f);
  end loop;
end $$;

commit;
notify pgrst, 'reload schema';
