\set ON_ERROR_STOP on
-- Test users
insert into auth.users values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b');

create or replace function pg_temp.check(cond boolean, msg text) returns void language plpgsql as $$
begin if not cond then raise exception 'TEST FAILED: %', msg; end if; raise notice 'ok - %', msg; end $$;
grant execute on function pg_temp.check(boolean, text) to authenticated, anon;

-- 1. Owner claims the dataset; a second account cannot.
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select pg_temp.check(public.claim_owner(), 'first user becomes owner');
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
select pg_temp.check(not public.claim_owner(), 'second user cannot claim ownership');
select pg_temp.check((public.sync_info()->>'isOwner')::boolean = false, 'second user is not owner');
do $$ begin
  perform public.push_changes('x', '[{"tbl":"accounts","id":"a1","grp":"g","base_rev":null,"deleted":false,"data":{"id":"a1"}}]');
  raise exception 'TEST FAILED: non-owner push allowed';
exception when others then
  if sqlerrm like 'TEST FAILED%' then raise; end if;
  raise notice 'ok - non-owner push rejected (%)', sqlerrm;
end $$;

-- 2. Direct table writes are impossible, even for the owner.
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
do $$ begin
  insert into public.records (user_id, tbl, id, rev, data) values (auth.uid(), 'accounts', 'zz', 1, '{}');
  raise exception 'TEST FAILED: direct insert allowed';
exception when insufficient_privilege then raise notice 'ok - direct insert denied';
end $$;

-- 3. Basic push, revision check and conflict.
select pg_temp.check(
  (public.push_changes('ipad', '[{"tbl":"accounts","id":"chk","grp":"g1","base_rev":null,"deleted":false,"data":{"id":"chk","balance":1000}}]')->0->>'status') = 'ok',
  'insert account');
select pg_temp.check(
  (public.push_changes('phone', '[{"tbl":"accounts","id":"chk","grp":"g2","base_rev":null,"deleted":false,"data":{"id":"chk","balance":2000}}]')->0->>'status') = 'conflict',
  'stale base revision is a conflict, not an overwrite');
select pg_temp.check((select (data->>'balance')::int from public.records where id = 'chk') = 1000, 'conflicting balance not overwritten');
select pg_temp.check(
  (public.push_changes('ipad', format('[{"tbl":"accounts","id":"chk","grp":"g3","base_rev":%s,"deleted":false,"data":{"id":"chk","balance":1500}}]',
     (select rev from public.records where id='chk'))::jsonb)->0->>'status') = 'ok',
  'update with correct base revision');

-- 4. Duplicate point awards are rejected (same dedupe key, different ids).
select pg_temp.check(
  (public.push_changes('ipad', '[{"tbl":"ledger","id":"e1","grp":"m1","base_rev":null,"deleted":false,"data":{"id":"e1","type":"milestone_award","points":50,"dedupeKey":"milestone:M"}}]')->0->>'status') = 'ok',
  'milestone award accepted');
select pg_temp.check(
  (public.push_changes('phone', '[{"tbl":"ledger","id":"e2","grp":"m2","base_rev":null,"deleted":false,"data":{"id":"e2","type":"milestone_award","points":50,"dedupeKey":"milestone:M"}}]')->0->>'reason') = 'duplicate',
  'duplicate milestone award from another device rejected');
select pg_temp.check(
  (public.push_changes('ipad', '[{"tbl":"ledger","id":"e1","grp":"m3","base_rev":null,"deleted":false,"data":{"id":"e1","type":"milestone_award","points":50,"dedupeKey":"milestone:M"}}]')->0->>'status') = 'ok',
  'resending the same event is idempotent');
select pg_temp.check((select count(*) from public.records where tbl='ledger') = 1, 'exactly one award stored');

-- 5. Ledger is append-only.
select pg_temp.check(
  (public.push_changes('ipad', '[{"tbl":"ledger","id":"e1","grp":"m4","base_rev":null,"deleted":true,"data":null}]')->0->>'reason') = 'immutable',
  'ledger events cannot be deleted');
select pg_temp.check(
  (public.push_changes('ipad', '[{"tbl":"ledger","id":"e1","grp":"m5","base_rev":null,"deleted":false,"data":{"id":"e1","type":"milestone_award","points":5000,"dedupeKey":"milestone:M"}}]')->0->>'reason') = 'immutable',
  'ledger events cannot be altered');

-- 6. Point validation: reservation beyond available points rejected atomically with its allocation.
reset role;
select pg_temp.check(public.available_points('00000000-0000-0000-0000-00000000000a') = 50, 'available points = 50 (admin-only function)');
set role authenticated;
select pg_temp.check(
  (select jsonb_agg(x->>'status') from jsonb_array_elements(public.push_changes('phone', '[
    {"tbl":"allocations","id":"al1","grp":"R1","base_rev":null,"deleted":false,"data":{"id":"al1","amount":8000}},
    {"tbl":"reservations","id":"rs1","grp":"R1","base_rev":null,"deleted":false,"data":{"id":"rs1","allocationId":"al1","points":80}},
    {"tbl":"ledger","id":"lr1","grp":"R1","base_rev":null,"deleted":false,"data":{"id":"lr1","type":"reward_reservation","points":80,"dedupeKey":"reserve:rs1"}}
  ]')) x) = '["group_failed","group_failed","rejected"]'::jsonb,
  'over-budget reservation group rejected');
select pg_temp.check((select count(*) from public.records where id in ('al1','rs1','lr1')) = 0, 'rejected group left nothing behind');
select pg_temp.check(
  (select bool_and(x->>'status' = 'ok') from jsonb_array_elements(public.push_changes('phone', '[
    {"tbl":"allocations","id":"al2","grp":"R2","base_rev":null,"deleted":false,"data":{"id":"al2","amount":3000}},
    {"tbl":"reservations","id":"rs2","grp":"R2","base_rev":null,"deleted":false,"data":{"id":"rs2","allocationId":"al2","points":30}},
    {"tbl":"ledger","id":"lr2","grp":"R2","base_rev":null,"deleted":false,"data":{"id":"lr2","type":"reward_reservation","points":30,"dedupeKey":"reserve:rs2"}}
  ]')) x),
  'affordable reservation group accepted');
select pg_temp.check(
  (select x->>'reason' from jsonb_array_elements(public.push_changes('ipad', '[
    {"tbl":"ledger","id":"lr3","grp":"R3","base_rev":null,"deleted":false,"data":{"id":"lr3","type":"reward_reservation","points":30,"dedupeKey":"reserve:rs3"}}
  ]')) x) = 'insufficient_points',
  'second device cannot spend the same points (only 20 left)');
select pg_temp.check(
  (select x->>'reason' from jsonb_array_elements(public.push_changes('ipad', '[
    {"tbl":"reservations","id":"rs9","grp":"R4","base_rev":null,"deleted":false,"data":{"id":"rs9","allocationId":"al2","points":1}}
  ]')) x) = 'duplicate',
  'one reservation per budget allocation');

-- 7. One snapshot per financial review.
select pg_temp.check((public.push_changes('ipad', '[{"tbl":"snapshots","id":"s1","grp":"S1","base_rev":null,"deleted":false,"data":{"id":"s1","reviewId":"rv1"}}]')->0->>'status') = 'ok', 'snapshot stored');
select pg_temp.check((public.push_changes('phone', '[{"tbl":"snapshots","id":"s2","grp":"S2","base_rev":null,"deleted":false,"data":{"id":"s2","reviewId":"rv1"}}]')->0->>'reason') = 'duplicate', 'second snapshot for the same review rejected');

-- 8. RLS: the other account sees nothing.
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000b';
select pg_temp.check((select count(*) from public.records) = 0, 'non-owner sees zero rows (RLS)');
reset role;
set role anon;
do $$ begin
  perform count(*) from public.records;
  raise exception 'TEST FAILED: anon can read records';
exception when insufficient_privilege then raise notice 'ok - anonymous access denied';
end $$;
reset role;

-- 9. Reset starts a new epoch.
set role authenticated;
set request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000a';
select pg_temp.check(public.reset_dataset() = 2, 'reset increments epoch');
select pg_temp.check((select count(*) from public.records) = 0, 'reset cleared owner rows');
reset role;
\echo ALL SQL TESTS PASSED
