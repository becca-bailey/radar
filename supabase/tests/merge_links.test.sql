-- merge_links folds a user's colliding saves together instead of dropping one
-- (RAD-93). Run with `npx supabase test db`.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(19);

-- Users: a saved both (old via Apple News, earlier, with shares), b saved only
-- the old Link, c saved both with a note only on the old save, d saved both
-- under the same URL.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'merge-a@example.test'),
  ('00000000-0000-0000-0000-00000000000b', 'merge-b@example.test'),
  ('00000000-0000-0000-0000-00000000000c', 'merge-c@example.test'),
  ('00000000-0000-0000-0000-00000000000d', 'merge-d@example.test'),
  ('00000000-0000-0000-0000-00000000000e', 'merge-e@example.test');

insert into public.links (id, canonical_url) values
  ('00000000-0000-0000-0000-0000000000f1', 'https://merge-test.example/old'),
  ('00000000-0000-0000-0000-0000000000f2', 'https://merge-test.example/article');

insert into public.groups (id, owner_id, name) values
  ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', 'One'),
  ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-00000000000a', 'Two');

insert into public.saves (id, user_id, link_id, original_url, note, own_work, created_at) values
  -- a: old save, Apple News, earlier
  ('00000000-0000-0000-0000-000000000a01', '00000000-0000-0000-0000-00000000000a',
   '00000000-0000-0000-0000-0000000000f1', 'https://apple.news/Aabc', 'Read this one', true,
   '2026-12-01 10:00+00'),
  -- a: surviving save, direct, later
  ('00000000-0000-0000-0000-000000000a02', '00000000-0000-0000-0000-00000000000a',
   '00000000-0000-0000-0000-0000000000f2', 'https://merge-test.example/article', 'Second look', false,
   '2026-12-05 10:00+00'),
  -- b: only the old Link
  ('00000000-0000-0000-0000-000000000b01', '00000000-0000-0000-0000-00000000000b',
   '00000000-0000-0000-0000-0000000000f1', 'https://apple.news/Aabc', 'B note', false,
   '2026-12-02 10:00+00'),
  -- c: note only on the old save
  ('00000000-0000-0000-0000-000000000c01', '00000000-0000-0000-0000-00000000000c',
   '00000000-0000-0000-0000-0000000000f1', 'https://apple.news/Aabc', 'Only here', false,
   '2026-12-06 10:00+00'),
  ('00000000-0000-0000-0000-000000000c02', '00000000-0000-0000-0000-00000000000c',
   '00000000-0000-0000-0000-0000000000f2', 'https://merge-test.example/article', '  ', false,
   '2026-12-03 10:00+00'),
  -- d: same URL and same note on both
  ('00000000-0000-0000-0000-000000000d01', '00000000-0000-0000-0000-00000000000d',
   '00000000-0000-0000-0000-0000000000f1', 'https://merge-test.example/article', 'Same', false,
   '2026-12-01 10:00+00'),
  ('00000000-0000-0000-0000-000000000d02', '00000000-0000-0000-0000-00000000000d',
   '00000000-0000-0000-0000-0000000000f2', 'https://merge-test.example/article', 'Same', false,
   '2026-12-02 10:00+00'),
  -- e: survivor already has an extra URL; notes differ only in spacing
  ('00000000-0000-0000-0000-000000000e01', '00000000-0000-0000-0000-00000000000e',
   '00000000-0000-0000-0000-0000000000f1', 'https://a-first.example/x', 'Great  read', false,
   '2026-12-01 10:00+00'),
  ('00000000-0000-0000-0000-000000000e02', '00000000-0000-0000-0000-00000000000e',
   '00000000-0000-0000-0000-0000000000f2', 'https://merge-test.example/article', 'Great read', false,
   '2026-12-02 10:00+00');

update public.saves set other_urls = array['https://z-earlier.example/gift']
where id = '00000000-0000-0000-0000-000000000e02';

insert into public.shares (save_id, group_id, shared_at, picked_at, removed_at) values
  -- a's old save: shared to One (earlier, picked) and Two
  ('00000000-0000-0000-0000-000000000a01', '00000000-0000-0000-0000-0000000000a1',
   '2026-12-01 11:00+00', '2026-12-04 09:00+00', null),
  ('00000000-0000-0000-0000-000000000a01', '00000000-0000-0000-0000-0000000000a2',
   '2026-12-01 12:00+00', null, null),
  -- a's surviving save: shared to One again, later, not picked
  ('00000000-0000-0000-0000-000000000a02', '00000000-0000-0000-0000-0000000000a1',
   '2026-12-05 11:00+00', null, null);

select lives_ok(
  $$ select public.merge_links('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000f2') $$,
  'merge_links runs'
);

select is(
  (select count(*)::int from public.links where id = '00000000-0000-0000-0000-0000000000f1'),
  0, 'the old Link is gone'
);

-- a: one save, folded
select is(
  (select count(*)::int from public.saves where user_id = '00000000-0000-0000-0000-00000000000a'),
  1, 'a keeps one save'
);
select is(
  (select note from public.saves where id = '00000000-0000-0000-0000-000000000a02'),
  'Read this one / Second look', 'both notes are kept, oldest first'
);
select is(
  (select original_url from public.saves where id = '00000000-0000-0000-0000-000000000a02'),
  'https://merge-test.example/article', 'the surviving save keeps its own URL'
);
select is(
  (select other_urls from public.saves where id = '00000000-0000-0000-0000-000000000a02'),
  array['https://apple.news/Aabc'], 'the Apple News URL is kept in other_urls'
);
select is(
  (select created_at from public.saves where id = '00000000-0000-0000-0000-000000000a02'),
  '2026-12-01 10:00+00'::timestamptz, 'the earlier save time is kept'
);
select ok(
  (select own_work from public.saves where id = '00000000-0000-0000-0000-000000000a02'),
  'own_work carries over'
);

-- a's shares: One merged, Two moved
select is(
  (select count(*)::int from public.shares where save_id = '00000000-0000-0000-0000-000000000a02'),
  2, 'a still has a share in each group'
);
select is(
  (select shared_at from public.shares
   where save_id = '00000000-0000-0000-0000-000000000a02' and group_id = '00000000-0000-0000-0000-0000000000a1'),
  '2026-12-01 11:00+00'::timestamptz, 'a merged share keeps the earlier share time'
);
select is(
  (select picked_at from public.shares
   where save_id = '00000000-0000-0000-0000-000000000a02' and group_id = '00000000-0000-0000-0000-0000000000a1'),
  '2026-12-04 09:00+00'::timestamptz, 'a merged share keeps the pick'
);
select is(
  (select shared_at from public.shares
   where save_id = '00000000-0000-0000-0000-000000000a02' and group_id = '00000000-0000-0000-0000-0000000000a2'),
  '2026-12-01 12:00+00'::timestamptz, 'a share only the old save had moves over'
);

-- b: moved as is
select is(
  (select link_id from public.saves where id = '00000000-0000-0000-0000-000000000b01'),
  '00000000-0000-0000-0000-0000000000f2'::uuid, 'a save with no collision moves to the surviving Link'
);
select is(
  (select other_urls from public.saves where id = '00000000-0000-0000-0000-000000000b01'),
  '{}'::text[], 'a moved save has no other_urls'
);

-- c: blank note on the survivor takes the old note
select is(
  (select note from public.saves where id = '00000000-0000-0000-0000-000000000c02'),
  'Only here', 'a blank note takes the other save''s note'
);

-- d: same note and URL are not doubled
select is(
  (select note from public.saves where id = '00000000-0000-0000-0000-000000000d02'),
  'Same', 'an identical note is not repeated'
);
select is(
  (select other_urls from public.saves where id = '00000000-0000-0000-0000-000000000d02'),
  '{}'::text[], 'the same URL is not added to other_urls'
);

-- e: arrival order kept, spacing-only note differences not doubled
select is(
  (select other_urls from public.saves where id = '00000000-0000-0000-0000-000000000e02'),
  array['https://z-earlier.example/gift', 'https://a-first.example/x'], 'other_urls keep the order they arrived in'
);
select is(
  (select note from public.saves where id = '00000000-0000-0000-0000-000000000e02'),
  'Great read', 'notes that differ only in spacing are not doubled'
);

select * from finish();
rollback;
