\set ON_ERROR_STOP on
-- Revision 1.1 rules. Runs after 10_sync_tests.sql (which ends with an empty dataset, epoch 2).
create or replace function pg_temp.check(cond boolean, msg text) returns void language plpgsql as $$
begin if not cond then raise exception 'TEST FAILED: %', msg; end if; raise notice 'ok - %', msg; end $$;
grant execute on function pg_temp.check(boolean, text) to authenticated, anon;

set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';

-- Achievement award and cycle bonus count toward available points.
select pg_temp.check(
  (select bool_and(x->>'status' = 'ok') from jsonb_array_elements(public.push_changes('ipad', '[
    {"tbl":"ledger","id":"a1","grp":"A1","base_rev":null,"deleted":false,"data":{"id":"a1","type":"achievement_award","points":40,"dedupeKey":"achievement:I1"}},
    {"tbl":"ledger","id":"b1","grp":"B1","base_rev":null,"deleted":false,"data":{"id":"b1","type":"cycle_bonus","points":100,"dedupeKey":"cycle-bonus:C1"}}
  ]')) x), 'achievement award and cycle bonus stored');
reset role;
select pg_temp.check(public.available_points('00000000-0000-0000-0000-00000000000a') = 140, 'awards count toward available points');
set role authenticated;

-- Duplicate achievement award / cycle bonus from another device rejected.
select pg_temp.check(
  (public.push_changes('phone', '[{"tbl":"ledger","id":"a2","grp":"A2","base_rev":null,"deleted":false,"data":{"id":"a2","type":"achievement_award","points":40,"dedupeKey":"achievement:I1"}}]')->0->>'reason') = 'duplicate',
  'duplicate achievement award rejected');
select pg_temp.check(
  (public.push_changes('phone', '[{"tbl":"ledger","id":"b2","grp":"B2","base_rev":null,"deleted":false,"data":{"id":"b2","type":"cycle_bonus","points":100,"dedupeKey":"cycle-bonus:C1"}}]')->0->>'reason') = 'duplicate',
  'duplicate cycle bonus rejected');

-- Spending achievement points works.
select pg_temp.check(
  (public.push_changes('ipad', '[{"tbl":"ledger","id":"r1","grp":"R1","base_rev":null,"deleted":false,"data":{"id":"r1","type":"reward_reservation","points":120,"dedupeKey":"reserve:x"}}]')->0->>'status') = 'ok',
  'reservation funded by achievement points accepted');

-- One active cycle per account.
select pg_temp.check(
  (public.push_changes('ipad', '[{"tbl":"achievementCycles","id":"c1","grp":"C1","base_rev":null,"deleted":false,"data":{"id":"c1","status":"active"}}]')->0->>'status') = 'ok',
  'first active cycle accepted');
select pg_temp.check(
  (public.push_changes('phone', '[{"tbl":"achievementCycles","id":"c2","grp":"C2","base_rev":null,"deleted":false,"data":{"id":"c2","status":"draft"}}]')->0->>'status') = 'ok',
  'draft cycle accepted alongside the active one');
select pg_temp.check(
  (public.push_changes('phone', format('[{"tbl":"achievementCycles","id":"c2","grp":"C3","base_rev":%s,"deleted":false,"data":{"id":"c2","status":"active"}}]',
    (select rev from public.records where id = 'c2'))::jsonb)->0->>'reason') = 'duplicate',
  'second active cycle rejected');
select pg_temp.check((select data->>'status' from public.records where id = 'c2') = 'draft', 'rejected activation left the draft unchanged');
select pg_temp.check(
  (select bool_and(x->>'status' = 'ok') from jsonb_array_elements(public.push_changes('phone', format('[
    {"tbl":"achievementCycles","id":"c1","grp":"C4","base_rev":%s,"deleted":false,"data":{"id":"c1","status":"completed"}},
    {"tbl":"achievementCycles","id":"c2","grp":"C4","base_rev":%s,"deleted":false,"data":{"id":"c2","status":"active"}}
  ]', (select rev from public.records where id = 'c1'), (select rev from public.records where id = 'c2'))::jsonb)) x),
  'completing one cycle and activating the next in one group is accepted');
reset role;
\echo ALL REVISION 1.1 SQL TESTS PASSED
