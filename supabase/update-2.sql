-- Update 2: reporting, hiding people, and banning.
-- Run once in the SQL editor, after update-1.sql.
--
-- To see reports:           select * from private.reports order by created_at desc;
-- To remove and ban someone: select private.ban(REPORT_NUMBER);
begin;

create table private.reports (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  reason text not null check (reason in ('fake', 'offensive', 'unsafe')),
  code text not null, -- open /s/<code> to see it while it's live
  address text,
  notes text,
  has_photo boolean not null,
  request_id uuid not null,
  poster text not null,
  reporter text not null,
  unique (request_id, reporter)
);
create table private.blocks (
  blocker text not null,
  blocked text not null,
  created_at timestamptz not null default now(),
  primary key (blocker, blocked)
);
create table private.banned (
  device_hash text primary key,
  created_at timestamptz not null default now()
);
alter table private.reports enable row level security;
alter table private.blocks enable row level security;
alter table private.banned enable row level security;

-- Hides everything from the person who made a request. With a reason, it's reported too.
create function public.block_poster(p_secret text, p_id uuid, p_reason text default null) returns void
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
  if p_reason is not null then
    insert into private.reports (reason, code, address, notes, has_photo, request_id, poster, reporter)
      select p_reason, r.code, r.address, r.notes, r.has_photo, r.id, v_poster, v_device
      from public.shomer_requests r where r.id = p_id
      on conflict do nothing;
  end if;
end $$;

-- Which live requests this device has chosen not to see. Never says who made them.
create function public.hidden_requests(p_secret text) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select o.request_id from private.request_owners o
  join private.blocks b on b.blocked = o.device_hash
  where b.blocker = private.hash(p_secret)
$$;

create function private.ban(p_report bigint) returns text
language plpgsql volatile set search_path = '' as $$
declare v_poster text;
begin
  select poster into v_poster from private.reports where id = p_report;
  if v_poster is null then return 'No report with that number'; end if;
  insert into private.banned (device_hash) values (v_poster) on conflict do nothing;
  delete from public.shomer_requests r using private.request_owners o
    where o.request_id = r.id and o.device_hash = v_poster;
  return 'Removed and banned';
end $$;

create function private.refuse_banned() returns trigger
language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from private.banned b where b.device_hash = new.device_hash) then
    raise exception 'banned';
  end if;
  return new;
end $$;
create trigger refuse_banned before insert on private.request_owners
  for each row execute function private.refuse_banned();

create or replace function private.clean_up() returns void
language sql volatile set search_path = '' as $$
  delete from public.shomer_requests where expires_at <= now();
  delete from private.rate_log where created_at < now() - interval '1 hour';
  delete from private.reports where created_at < now() - interval '30 days';
  delete from private.blocks where created_at < now() - interval '1 year';
$$;

revoke execute on all functions in schema private from public, anon, authenticated;
revoke execute on function public.block_poster(text, uuid, text), public.hidden_requests(text) from public;
grant execute on function public.block_poster(text, uuid, text), public.hidden_requests(text) to anon, authenticated;

commit;
