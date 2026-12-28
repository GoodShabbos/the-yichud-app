-- Update 1: photos, short links and required notes.
-- Run once in the SQL editor, after schema.sql.
begin;

-- Short code used in links such as /s/k3mx7p. Leaves out letters and digits that look alike.
create function private.new_code() returns text
language sql volatile set search_path = '' as $$
  select string_agg(substr('abcdefghijkmnpqrstuvwxyz23456789', get_byte(u.b, i) % 32 + 1, 1), '')
  from (select uuid_send(gen_random_uuid()) as b) u, generate_series(0, 5) i
$$;

alter table public.shomer_requests
  add column code text not null unique default private.new_code(),
  add column has_photo boolean not null default false;

-- Kept with the request, so a photo is always deleted at the same moment as its dot.
create table private.request_photos (
  request_id uuid primary key references public.shomer_requests(id) on delete cascade,
  jpeg bytea not null check (octet_length(jpeg) <= 400000 and substring(jpeg from 1 for 3) = '\xffd8ff'::bytea)
);
alter table private.request_photos enable row level security;

drop function public.place_request(text, double precision, double precision, int, text, text);
drop function public.my_request(text);
drop function public.active_requests();

create function public.active_requests()
returns table (id uuid, lat double precision, lng double precision, seconds_left double precision, address text, notes text, code text, has_photo boolean)
language sql stable security invoker set search_path = '' as $$
  select r.id, r.lat, r.lng, extract(epoch from r.expires_at - now())::double precision, r.address, r.notes, r.code, r.has_photo
  from public.shomer_requests r where r.expires_at > now()
  order by r.created_at desc limit 1000
$$;

create function public.my_request(p_secret text)
returns table (id uuid, lat double precision, lng double precision, seconds_left double precision, address text, notes text, code text, has_photo boolean, until_removed boolean)
language sql stable security definer set search_path = '' as $$
  select r.id, r.lat, r.lng, extract(epoch from r.expires_at - now())::double precision, r.address, r.notes, r.code, r.has_photo, r.until_removed
  from public.shomer_requests r
  join private.request_owners o on o.request_id = r.id
  where o.device_hash = private.hash(p_secret) and r.expires_at > now()
$$;

create function public.request_photo(p_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select replace(encode(p.jpeg, 'base64'), chr(10), '')
  from private.request_photos p join public.shomer_requests r on r.id = p.request_id
  where r.id = p_id and r.expires_at > now()
$$;

create function public.place_request(p_secret text, p_lat double precision, p_lng double precision, p_minutes int default null,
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

  insert into public.shomer_requests (lat, lng, address, notes, has_photo, until_removed, expires_at)
    values (p_lat, p_lng, nullif(btrim(p_address), ''), btrim(p_notes), p_photo is not null, p_minutes is null,
            now() + coalesce(make_interval(mins => p_minutes), interval '12 hours'))
    returning shomer_requests.id into v_id;
  insert into private.request_owners (device_hash, request_id) values (v_device, v_id);
  if p_photo is not null then
    insert into private.request_photos (request_id, jpeg) values (v_id, decode(p_photo, 'base64'));
  end if;

  return query select * from public.my_request(p_secret);
end $$;

revoke all on all tables in schema private from public, anon, authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
revoke execute on function public.active_requests(), public.my_request(text), public.request_photo(uuid),
  public.place_request(text, double precision, double precision, int, text, text, text) from public;
grant execute on function public.active_requests(), public.my_request(text), public.request_photo(uuid),
  public.place_request(text, double precision, double precision, int, text, text, text) to anon, authenticated;

commit;
notify pgrst, 'reload schema';
