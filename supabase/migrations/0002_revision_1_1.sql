-- =============================================================================
-- Aurum Revision 1.1 — sync rules for achievements and cycles
--
-- Run ONCE in the Supabase SQL Editor, after 0001_aurum_sync.sql, and BEFORE
-- updating Aurum to Revision 1.1 on your devices. Safe to run again.
--
-- This script changes RULES only. It does not modify, move or delete any of
-- your data (no UPDATE / DELETE / DROP TABLE statements).
--
-- 1. available_points() also counts Individual Achievement Awards and Cycle
--    Completion Bonuses, so points earned from achievements can be spent.
-- 2. At most ONE active achievement cycle per account, enforced by the
--    database across devices. A second activation is rejected as a duplicate
--    and undone on the device that attempted it.
-- 3. Achievement awards and cycle bonuses are already protected against
--    duplicates by the existing unique ledger dedupe-key index
--    ("achievement:<instance>" and "cycle-bonus:<cycle>").
-- =============================================================================

create or replace function public.available_points(p_user uuid) returns bigint
language sql stable security definer set search_path = public as $$
  select coalesce(sum(case
    when data->>'type' in ('routine_award','milestone_award','threshold_award','project_bonus','correction',
                           'achievement_award','cycle_bonus') then (data->>'points')::bigint
    when data->>'type' = 'reward_reservation' then -(data->>'points')::bigint
    when data->>'type' = 'reservation_release' then (data->>'points')::bigint
    else 0 end), 0)
  from public.records where user_id = p_user and tbl = 'ledger' and not deleted;
$$;

revoke all on function public.available_points(uuid) from public, anon, authenticated;

create unique index if not exists records_one_active_cycle
  on public.records (user_id)
  where tbl = 'achievementCycles' and not deleted and data->>'status' = 'active';
