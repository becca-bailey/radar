/**
 * Backfill for RAD-87: links saved before RAD-85 still have the whole social
 * post caption as their title. This gives them a short title the same way
 * ingest does now (see ingest.ts), keeping the old one in
 * metadata.originalTitle. Run by hand with scripts/backfill-short-titles.ts.
 *
 * Safe to re-run: a link that has metadata.originalTitle is never touched
 * again, and a link the model gave nothing usable for is left as it is (a
 * re-run asks again).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { cleanShortTitle, needsShortTitle, withOriginalTitle } from './titles';

export interface LongTitleLink {
  id: string;
  title: string;
  lead_text: string | null;
  full_text: string | null;
  metadata: Record<string, unknown> | null;
}

export interface ShortTitleUpdate {
  id: string;
  title: string;
  full_text: string;
  metadata: Record<string, unknown>;
}

/** The lead ingest would have passed: the stored lead, else the text's opening. */
export function leadFor(link: Pick<LongTitleLink, 'lead_text' | 'full_text'>): string {
  return (link.lead_text || (link.full_text ?? '').slice(0, 400)).trim();
}

/** What to write for this link given the model's answer, or null to leave it alone. */
export function planShortTitle(link: LongTitleLink, raw: string | null): ShortTitleUpdate | null {
  if (link.metadata?.originalTitle || !needsShortTitle(link.title)) return null;
  const short = cleanShortTitle(raw, link.title);
  if (!short) return null;
  return {
    id: link.id,
    title: short,
    full_text: withOriginalTitle(link.full_text, link.title),
    metadata: { ...(link.metadata ?? {}), originalTitle: link.title },
  };
}

export interface BackfillDeps {
  /** Pages of links that may need a short title. */
  links(): AsyncIterable<LongTitleLink[]>;
  shortTitle(title: string, lead: string): Promise<string | null>;
  /** Write the update; false when the link changed since it was read. */
  save(update: ShortTitleUpdate, link: LongTitleLink): Promise<boolean>;
  /** Model calls in flight at once. */
  concurrency?: number;
  /** Report what would change without writing anything. */
  dryRun?: boolean;
  log?: (line: string) => void;
}

export interface BackfillCounts {
  /** Got a short title (in a dry run: would have). */
  updated: number;
  /** The model returned nothing usable; left as they were. */
  skipped: number;
  /** Changed since they were read (re-ingested, say); left as they were. */
  changed: number;
  /** The write failed; see the log. */
  failed: number;
}

export async function backfillShortTitles(deps: BackfillDeps): Promise<BackfillCounts> {
  const counts: BackfillCounts = { updated: 0, skipped: 0, changed: 0, failed: 0 };
  const log = deps.log ?? (() => {});
  const concurrency = Math.max(1, deps.concurrency ?? 8);

  async function one(link: LongTitleLink): Promise<void> {
    const update = planShortTitle(link, await deps.shortTitle(link.title, leadFor(link)));
    if (!update) {
      counts.skipped++;
      log(`skip   ${link.id}  ${oneLine(link.title)}`);
      return;
    }
    if (deps.dryRun) {
      counts.updated++;
      log(`would  ${link.id}  ${update.title}  ⟵  ${oneLine(link.title)}`);
      return;
    }
    try {
      if (await deps.save(update, link)) {
        counts.updated++;
        log(`update ${link.id}  ${update.title}`);
      } else {
        counts.changed++;
        log(`moved  ${link.id}  changed since it was read; left alone`);
      }
    } catch (err) {
      counts.failed++;
      log(`fail   ${link.id}  ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  for await (const page of deps.links()) {
    const todo = page.filter((link) => !link.metadata?.originalTitle && needsShortTitle(link.title));
    for (let i = 0; i < todo.length; i += concurrency) {
      await Promise.all(todo.slice(i, i + concurrency).map(one));
    }
  }
  return counts;
}

function oneLine(s: string, max = 100): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * Ready links with no originalTitle yet, a page at a time. Titles are read
 * first and the archived text only for the long ones, since that can be large.
 * Keyset paging on id, so rows dropping out of the filter as they're updated
 * don't shift later pages.
 */
export async function* linksNeedingShortTitles(
  db: SupabaseClient,
  pageSize = 500,
  textBatch = 25
): AsyncIterable<LongTitleLink[]> {
  let after: string | null = null;
  for (;;) {
    let query = db
      .from('links')
      .select('id, title')
      .eq('status', 'ready')
      .is('metadata->>originalTitle', null)
      .not('title', 'is', null)
      .order('id')
      .limit(pageSize);
    if (after) query = query.gt('id', after);
    const { data, error } = await query;
    if (error) throw new Error(`reading links: ${error.message}`);
    const rows = (data ?? []) as Array<{ id: string; title: string }>;
    if (rows.length === 0) return;
    after = rows[rows.length - 1].id;

    const ids = rows.filter((r) => needsShortTitle(r.title)).map((r) => r.id);
    for (let i = 0; i < ids.length; i += textBatch) {
      const { data: full, error: fullErr } = await db
        .from('links')
        .select('id, title, lead_text, full_text, metadata')
        .in('id', ids.slice(i, i + textBatch))
        .order('id');
      if (fullErr) throw new Error(`reading links: ${fullErr.message}`);
      yield (full ?? []) as LongTitleLink[];
    }
    if (rows.length < pageSize) return;
  }
}

/**
 * Write one short title, only if the link still has the title it was read
 * with and no originalTitle: ingest may have re-archived it in the meantime.
 */
export async function saveShortTitle(db: SupabaseClient, update: ShortTitleUpdate, link: LongTitleLink): Promise<boolean> {
  const { data, error } = await db
    .from('links')
    .update({ title: update.title, full_text: update.full_text, metadata: update.metadata })
    .eq('id', update.id)
    .eq('title', link.title)
    .is('metadata->>originalTitle', null)
    .select('id');
  if (error) throw new Error(error.message);
  return (data ?? []).length > 0;
}
