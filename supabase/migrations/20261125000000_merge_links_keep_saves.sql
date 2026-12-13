-- RAD-93: when two Links turn out to be the same article, a user who saved
-- both used to lose the old save outright: its note, the URL they shared
-- (an apple.news link, say) and its group shares went with it. Now the old
-- save is folded into the surviving one.
--
-- saves.other_urls holds the other URLs a user shared for the same article,
-- next to original_url. "Other ways to read" (RAD-89) lists them.

alter table public.saves add column other_urls text[] not null default '{}';

create or replace function public.merge_links (old_id uuid, new_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Colliding pairs: s is on the old Link, t on the surviving one, same user.

  -- 1. Both saves were shared to the same group: keep t's share, with the
  --    earlier share time, the earlier pick, and the owner's removal if
  --    either share was removed. s's share goes when s is deleted.
  update public.shares tsh
  set
    shared_at = least(tsh.shared_at, ssh.shared_at),
    picked_at = least(tsh.picked_at, ssh.picked_at),
    removed_at = least(tsh.removed_at, ssh.removed_at)
  from public.shares ssh, public.saves s, public.saves t
  where s.link_id = old_id
    and t.link_id = new_id
    and t.user_id = s.user_id
    and ssh.save_id = s.id
    and tsh.save_id = t.id
    and tsh.group_id = ssh.group_id;

  -- 2. s's other shares move to t.
  update public.shares ssh
  set save_id = t.id
  from public.saves s, public.saves t
  where s.link_id = old_id
    and t.link_id = new_id
    and t.user_id = s.user_id
    and ssh.save_id = s.id
    and not exists (
      select 1 from public.shares x where x.save_id = t.id and x.group_id = ssh.group_id
    );

  -- 3. Fold s into t: notes joined oldest first, every shared URL kept,
  --    the earlier save time (so it stays put in the archive), own_work if
  --    either had it.
  update public.saves t
  set
    note = case
      when nullif(btrim(t.note), '') is null then s.note
      when nullif(btrim(s.note), '') is null
        or regexp_replace(btrim(s.note), '\s+', ' ', 'g') = regexp_replace(btrim(t.note), '\s+', ' ', 'g')
        then t.note
      when s.created_at < t.created_at then btrim(s.note) || ' / ' || btrim(t.note)
      else btrim(t.note) || ' / ' || btrim(s.note)
    end,
    -- In the order they arrived: t's own extras, then what s was shared as.
    other_urls = array(
      select u
      from unnest(t.other_urls || s.original_url || s.other_urls) with ordinality as x (u, n)
      where u <> t.original_url
      group by u
      order by min(n)
    ),
    created_at = least(t.created_at, s.created_at),
    own_work = t.own_work or s.own_work
  from public.saves s
  where s.link_id = old_id
    and t.link_id = new_id
    and t.user_id = s.user_id;

  -- 4. Drop the folded saves (cascades the shares merged in step 1).
  delete from public.saves s
  using public.saves t
  where s.link_id = old_id
    and t.link_id = new_id
    and t.user_id = s.user_id;

  update public.saves set link_id = new_id where link_id = old_id;

  -- Cascades the old ingest job.
  delete from public.links where id = old_id;
end;
$$;

revoke all on function public.merge_links (uuid, uuid) from public, anon, authenticated;
