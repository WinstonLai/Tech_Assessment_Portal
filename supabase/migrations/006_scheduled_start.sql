-- Optional scheduled start: an admin can issue a candidate's account now and have access open at an agreed time.
--
-- access_starts_at is null for "open immediately", so existing candidates are unaffected. Before that time the
-- candidate can sign in and read their own row, but every RLS policy built on candidate_has_access() /
-- candidate_can_edit() (intro, questions, answers, sample-data download) refuses them, and heartbeat() /
-- submit_assessment() raise ACCESS_NOT_STARTED.
--
-- Apply after 001-005, and BEFORE deploying the admin-candidates function and frontend that send
-- access_starts_at. Idempotent: safe to re-run in the Supabase SQL editor.
-- Re-running 001_init.sql puts the old functions back (which ignore the start time), so re-run this file after it.

alter table public.candidates add column if not exists access_starts_at timestamptz;

alter table public.candidates drop constraint if exists candidates_access_window;
alter table public.candidates add constraint candidates_access_window
  check (access_starts_at is null or access_starts_at < access_expires_at);

create or replace function public.candidate_has_access() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.candidates
    where id = auth.uid() and is_active and now() < access_expires_at
      and (access_starts_at is null or now() >= access_starts_at)
  );
$$;

create or replace function public.candidate_can_edit() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.candidates
    where id = auth.uid() and is_active and now() < access_expires_at and status <> 'submitted'
      and (access_starts_at is null or now() >= access_starts_at)
  );
$$;

-- Same as 001, plus the start check. A null access_starts_at makes the comparison null, so it never raises.
create or replace function public.heartbeat() returns public.candidates
language plpgsql security definer set search_path = public as $$
declare c public.candidates;
begin
  select * into c from public.candidates where id = auth.uid() for update;
  if not found then raise exception 'Not a candidate account'; end if;
  if not c.is_active or now() >= c.access_expires_at then
    raise exception 'ACCESS_EXPIRED';
  end if;
  if c.status = 'submitted' then return c; end if;
  if now() < c.access_starts_at then raise exception 'ACCESS_NOT_STARTED'; end if;

  update public.candidates set
    active_seconds    = public._bank_active_time(c),
    last_heartbeat_at = now(),
    started_at        = coalesce(started_at, now()),
    status            = 'in_progress'
  where id = c.id
  returning * into c;
  return c;
end $$;

create or replace function public.submit_assessment() returns public.candidates
language plpgsql security definer set search_path = public as $$
declare c public.candidates;
begin
  select * into c from public.candidates where id = auth.uid() for update;
  if not found then raise exception 'Not a candidate account'; end if;
  if not c.is_active or now() >= c.access_expires_at then
    raise exception 'ACCESS_EXPIRED';
  end if;
  if c.status = 'submitted' then return c; end if;
  if now() < c.access_starts_at then raise exception 'ACCESS_NOT_STARTED'; end if;

  update public.candidates set
    active_seconds    = public._bank_active_time(c),
    last_heartbeat_at = null,
    started_at        = coalesce(started_at, now()),
    status            = 'submitted',
    submitted_at      = now()
  where id = c.id
  returning * into c;
  return c;
end $$;

-- Seconds the signed-in candidate still has to wait, by the server clock (0 = open). The waiting screen uses this
-- so that a wrong clock on the candidate's computer cannot open it early or keep it up past the agreed time.
create or replace function public.seconds_until_start() returns integer
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select greatest(0, ceil(extract(epoch from (access_starts_at - now()))))::integer
       from public.candidates where id = auth.uid()),
    0);
$$;

revoke all on function public.heartbeat()           from public, anon;
revoke all on function public.submit_assessment()   from public, anon;
revoke all on function public.seconds_until_start() from public, anon;
grant execute on function public.heartbeat()           to authenticated;
grant execute on function public.submit_assessment()   to authenticated;
grant execute on function public.seconds_until_start() to authenticated;
