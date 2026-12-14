-- =============================================================================
-- Aurum — Supabase schema for private single-user synchronisation
-- Run once in the Supabase SQL editor (or `supabase db push`).
--
-- Security model
--  * Exactly one owner. The first authenticated user to call claim_owner()
--    becomes the owner; every later account gets NO access, even if public
--    sign-up were accidentally left enabled.
--  * Row Level Security is enabled on every table. Clients may only SELECT
--    their own rows. All writes go through push_changes(), a SECURITY DEFINER
--    function that validates every change, so the browser can never bypass
--    duplicate prevention or point validation.
--  * The browser only ever holds the public "anon" key plus the owner's
--    session. The service_role key is never used by the app.
-- =============================================================================

create table if not exists public.app_owner (
  singleton boolean primary key default true check (singleton),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  epoch bigint not null default 1,
  claimed_at timestamptz not null default now()
);

create sequence if not exists public.records_rev_seq;

create table if not exists public.records (
  user_id uuid not null references auth.users (id) on delete cascade,
  tbl text not null check (tbl ~ '^[a-zA-Z]{2,40}$'),
  id text not null check (length(id) between 1 and 200),
  rev bigint not null,
  deleted boolean not null default false,
  data jsonb,
  updated_by text,
  updated_at timestamptz not null default now(),
  primary key (user_id, tbl, id)
);

create index if not exists records_user_rev on public.records (user_id, rev);

-- Duplicate prevention, enforced by the database itself.
create unique index if not exists records_unique_ledger_dedupe
  on public.records (user_id, (data->>'dedupeKey'))
  where tbl = 'ledger' and not deleted and data ? 'dedupeKey';
create unique index if not exists records_unique_snapshot_review
  on public.records (user_id, (data->>'reviewId'))
  where tbl = 'snapshots' and not deleted;
create unique index if not exists records_unique_reservation_allocation
  on public.records (user_id, (data->>'allocationId'))
  where tbl = 'reservations' and not deleted;

alter table public.app_owner enable row level security;
alter table public.records enable row level security;

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.app_owner o where o.user_id = auth.uid());
$$;

drop policy if exists owner_reads_self on public.app_owner;
create policy owner_reads_self on public.app_owner for select to authenticated
  using (user_id = auth.uid());

drop policy if exists owner_reads_records on public.records;
create policy owner_reads_records on public.records for select to authenticated
  using (user_id = auth.uid() and public.is_owner());

-- No insert/update/delete policies: direct writes are impossible.
revoke insert, update, delete, truncate on public.records from anon, authenticated;
revoke insert, update, delete, truncate on public.app_owner from anon, authenticated;
revoke all on public.records from anon;
revoke all on public.app_owner from anon;
grant select on public.records to authenticated;
grant select on public.app_owner to authenticated;

-- -----------------------------------------------------------------------------
-- Ownership
-- -----------------------------------------------------------------------------
create or replace function public.claim_owner() returns boolean
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'not authenticated'; end if;
  perform pg_advisory_xact_lock(hashtext('aurum_owner'));
  if not exists (select 1 from public.app_owner) then
    insert into public.app_owner (user_id) values (uid);
    return true;
  end if;
  return exists (select 1 from public.app_owner where user_id = uid);
end $$;

create or replace function public.sync_info() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare uid uuid := auth.uid();
begin
  if uid is null or not public.is_owner() then
    return jsonb_build_object('isOwner', false, 'epoch', 0, 'maxRev', 0, 'count', 0);
  end if;
  return jsonb_build_object(
    'isOwner', true,
    'epoch', (select epoch from public.app_owner where user_id = uid),
    'maxRev', coalesce((select max(rev) from public.records where user_id = uid), 0),
    'count', (select count(*) from public.records where user_id = uid and not deleted));
end $$;

-- -----------------------------------------------------------------------------
-- Point availability on the authoritative dataset
-- -----------------------------------------------------------------------------
create or replace function public.available_points(p_user uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(sum(case
    when data->>'type' in ('routine_award','milestone_award','threshold_award','project_bonus','correction') then (data->>'points')::bigint
    when data->>'type' = 'reward_reservation' then -(data->>'points')::bigint
    when data->>'type' = 'reservation_release' then (data->>'points')::bigint
    else 0 end), 0)
  from public.records where user_id = p_user and tbl = 'ledger' and not deleted;
$$;

-- -----------------------------------------------------------------------------
-- push_changes: validated, grouped, atomic writes
--   p_changes: [{tbl, id, grp, base_rev, deleted, data}, ...]
--   returns:   [{tbl, id, status: ok|conflict|rejected|group_failed, rev, server, reason}, ...]
-- -----------------------------------------------------------------------------
create or replace function public.push_changes(p_device text, p_changes jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  results jsonb := '[]'::jsonb;
  grp_results jsonb;
  grp text;
  c jsonb;
  ex public.records%rowtype;
  new_rev bigint;
  failed jsonb;
  adds_reservation boolean;
  immutable_tbls text[] := array['ledger','snapshots','routineEntries'];
  v_tbl text; v_id text; v_deleted boolean; v_data jsonb; v_base bigint;
begin
  if uid is null or not public.is_owner() then raise exception 'not authorised'; end if;
  if jsonb_typeof(p_changes) <> 'array' then raise exception 'p_changes must be an array'; end if;
  if jsonb_array_length(p_changes) > 5000 then raise exception 'too many changes'; end if;
  -- Serialise all writes of this user: revisions are assigned in commit order.
  perform pg_advisory_xact_lock(hashtext(uid::text));

  for grp in
    select g from (select e->>'grp' as g, min(ord) as first from jsonb_array_elements(p_changes) with ordinality as t(e, ord) group by e->>'grp') s
    order by first
  loop
    grp_results := '[]'::jsonb;
    failed := null;
    adds_reservation := false;
    begin
      for c in select e from jsonb_array_elements(p_changes) with ordinality as t(e, ord) where e->>'grp' = grp order by ord loop
        v_tbl := c->>'tbl'; v_id := c->>'id';
        v_deleted := coalesce((c->>'deleted')::boolean, false);
        v_data := case when v_deleted then null else c->'data' end;
        v_base := nullif(c->>'base_rev', '')::bigint;
        if v_tbl is null or v_id is null or v_tbl !~ '^[a-zA-Z]{2,40}$' then
          failed := jsonb_build_object('tbl', v_tbl, 'id', v_id, 'status', 'rejected', 'reason', 'invalid');
          exit;
        end if;
        select * into ex from public.records r where r.user_id = uid and r.tbl = v_tbl and r.id = v_id for update;

        if v_tbl = any(immutable_tbls) then
          if v_deleted then
            failed := jsonb_build_object('tbl', v_tbl, 'id', v_id, 'status', 'rejected', 'reason', 'immutable'); exit;
          end if;
          if found then
            if ex.data = v_data then
              grp_results := grp_results || jsonb_build_object('tbl', v_tbl, 'id', v_id, 'status', 'ok', 'rev', ex.rev, 'reason', 'exists');
              continue;
            end if;
            failed := jsonb_build_object('tbl', v_tbl, 'id', v_id, 'status', 'rejected', 'reason', 'immutable'); exit;
          end if;
        elsif found then
          if ex.rev is distinct from v_base then
            if ex.deleted = v_deleted and ex.data is not distinct from v_data then
              grp_results := grp_results || jsonb_build_object('tbl', v_tbl, 'id', v_id, 'status', 'ok', 'rev', ex.rev);
              continue;
            end if;
            failed := jsonb_build_object('tbl', v_tbl, 'id', v_id, 'status', 'conflict', 'reason', 'stale_base',
              'server', jsonb_build_object('tbl', ex.tbl, 'id', ex.id, 'rev', ex.rev, 'deleted', ex.deleted, 'data', ex.data, 'updated_at', ex.updated_at));
            exit;
          end if;
        elsif v_base is not null then
          failed := jsonb_build_object('tbl', v_tbl, 'id', v_id, 'status', 'conflict', 'reason', 'missing', 'server', null);
          exit;
        end if;

        new_rev := nextval('public.records_rev_seq');
        begin
          insert into public.records as r (user_id, tbl, id, rev, deleted, data, updated_by, updated_at)
          values (uid, v_tbl, v_id, new_rev, v_deleted, v_data, p_device, now())
          on conflict (user_id, tbl, id) do update
            set rev = excluded.rev, deleted = excluded.deleted, data = excluded.data,
                updated_by = excluded.updated_by, updated_at = excluded.updated_at;
        exception when unique_violation then
          failed := jsonb_build_object('tbl', v_tbl, 'id', v_id, 'status', 'rejected', 'reason', 'duplicate');
          exit;
        end;
        if v_tbl = 'ledger' and v_data->>'type' = 'reward_reservation' then adds_reservation := true; end if;
        grp_results := grp_results || jsonb_build_object('tbl', v_tbl, 'id', v_id, 'status', 'ok', 'rev', new_rev);
      end loop;

      if failed is null and adds_reservation and public.available_points(uid) < 0 then
        select jsonb_build_object('tbl', 'ledger', 'id', e->>'id', 'status', 'rejected', 'reason', 'insufficient_points') into failed
        from jsonb_array_elements(p_changes) e
        where e->>'grp' = grp and e->>'tbl' = 'ledger' and e->'data'->>'type' = 'reward_reservation' limit 1;
      end if;

      if failed is not null then
        raise exception using errcode = 'P0001', message = 'aurum_group_failed';
      end if;
      results := results || grp_results;
    exception when sqlstate 'P0001' then
      -- The sub-transaction (this group) is rolled back; report every member.
      for c in select e from jsonb_array_elements(p_changes) with ordinality as t(e, ord) where e->>'grp' = grp order by ord loop
        if c->>'tbl' = failed->>'tbl' and c->>'id' = failed->>'id' then
          results := results || failed;
        else
          results := results || jsonb_build_object('tbl', c->>'tbl', 'id', c->>'id', 'status', 'group_failed',
            'reason', coalesce(failed->>'reason', failed->>'status'));
        end if;
      end loop;
    end;
  end loop;
  return results;
end $$;

-- -----------------------------------------------------------------------------
-- reset_dataset: owner-only, explicit "replace cloud data" action
-- -----------------------------------------------------------------------------
create or replace function public.reset_dataset() returns bigint
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); e bigint;
begin
  if uid is null or not public.is_owner() then raise exception 'not authorised'; end if;
  perform pg_advisory_xact_lock(hashtext(uid::text));
  delete from public.records where user_id = uid;
  update public.app_owner set epoch = epoch + 1 where user_id = uid returning epoch into e;
  return e;
end $$;

revoke all on function public.claim_owner() from public, anon;
revoke all on function public.sync_info() from public, anon;
revoke all on function public.push_changes(text, jsonb) from public, anon;
revoke all on function public.reset_dataset() from public, anon;
revoke all on function public.available_points(uuid) from public, anon, authenticated;
revoke all on function public.is_owner() from public, anon;
grant execute on function public.claim_owner() to authenticated;
grant execute on function public.sync_info() to authenticated;
grant execute on function public.push_changes(text, jsonb) to authenticated;
grant execute on function public.reset_dataset() to authenticated;
grant execute on function public.is_owner() to authenticated;

-- Realtime change notifications (respecting RLS) so other devices pull promptly.
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.records;
    exception when duplicate_object then null;
    end;
  end if;
end $$;
