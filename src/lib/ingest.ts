import { Readability } from '@mozilla/readability';
import type { SupabaseClient } from '@supabase/supabase-js';
import { parseHTML } from 'linkedom';
import { aggregatorTarget, isAggregatorUrl } from './aggregators';
import { archiveCheckFromMetadata, checkArchives } from './archiveSnapshots';
import { canonicalUrlFor, normalizeUrl, unwrapAmpCacheUrl } from './canonicalize';
import { embedAndCategorize } from './categorize';
import { shortTitleWithLlm } from './embeddings';
import { BlockedUrlError, fetchPage, type FetchedPage } from './fetchPage';
import { decodeHtmlEntities } from './htmlEntities';
import { extractOpenGraph } from './openGraph';
import { paywallFromFetch, paywallFromHtml, type PaywallSignal } from './paywall';
import { readingLinksEnabled } from './readingLinks';
import { sourceForUrl } from './sources';
import { cleanShortTitle, needsShortTitle } from './titles';

const MAX_ATTEMPTS = 3;
const MAX_TEXT_CHARS = 400_000;
const MAX_SNAPSHOT_CHARS = 800_000;
/** A retry within this long reuses the last archive check instead of asking again. */
const RECENT_ARCHIVE_CHECK_MS = 60 * 60_000;
/** Links whose archive snapshots are rechecked per ingest run. */
const ARCHIVE_RECHECKS_PER_RUN = 2;

/**
 * The site sits behind bot protection that challenged our fetch. Permanent
 * for our purposes: we don't try to get past it, so retrying won't help.
 */
class FetchChallengedError extends Error {}

export interface IngestSummary {
  processed: number;
  succeeded: number;
  failed: number;
  requeued: number;
  merged: number;
  /** Links whose archive snapshots were checked again (RAD-89). */
  rechecked: number;
}

/**
 * The ingest worker (PLAN.md §10): fetch → extract → embed → categorize →
 * store. Claims jobs optimistically so overlapping runs never double-process.
 */
export async function processIngestQueue(
  service: SupabaseClient,
  limit = 5
): Promise<IngestSummary> {
  const summary: IngestSummary = { processed: 0, succeeded: 0, failed: 0, requeued: 0, merged: 0, rechecked: 0 };

  const { data: jobs, error } = await service
    .from('ingest_jobs')
    .select('id, link_id, attempts')
    .eq('status', 'queued')
    .lte('run_after', new Date().toISOString())
    .order('id')
    .limit(limit);
  if (error) throw new Error(`Queue read failed: ${error.message}`);

  for (const job of jobs ?? []) {
    // Optimistic claim: only one runner wins the queued → running transition.
    const claim = await service
      .from('ingest_jobs')
      .update({ status: 'running', attempts: job.attempts + 1 })
      .eq('id', job.id)
      .eq('status', 'queued')
      .select('id');
    if (claim.error || !claim.data?.length) continue;

    summary.processed++;
    try {
      const outcome = await processOneLink(service, job.link_id);
      if (outcome === 'merged') summary.merged++;
      else summary.succeeded++;
      await service.from('ingest_jobs').update({ status: 'done', last_error: null }).eq('id', job.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const attempts = job.attempts + 1;
      // A blocked address won't become public on retry, and a bot challenge
      // won't go away for the same server, so fail those now.
      const permanent = err instanceof BlockedUrlError || err instanceof FetchChallengedError;
      if (attempts >= MAX_ATTEMPTS || permanent) {
        summary.failed++;
        await service
          .from('ingest_jobs')
          .update({ status: 'failed', last_error: message })
          .eq('id', job.id);
        await service.from('links').update({ status: 'failed' }).eq('id', job.link_id);
      } else {
        summary.requeued++;
        const backoffMinutes = 2 ** attempts; // 2, 4 minutes
        await service
          .from('ingest_jobs')
          .update({
            status: 'queued',
            last_error: message,
            run_after: new Date(Date.now() + backoffMinutes * 60_000).toISOString(),
          })
          .eq('id', job.id);
      }
    }
  }

  if (readingLinksEnabled()) {
    try {
      summary.rechecked = await recheckArchiveSnapshots(service, ARCHIVE_RECHECKS_PER_RUN);
    } catch (err) {
      // Enrichment, like categorization: never fail the run on it.
      console.warn('archive recheck failed:', err);
    }
  }

  return summary;
}

async function processOneLink(
  service: SupabaseClient,
  linkId: string
): Promise<'done' | 'merged'> {
  const { data: link, error } = await service
    .from('links')
    .select('id, canonical_url, title, metadata')
    .eq('id', linkId)
    .single();
  if (error) throw new Error(`Link ${linkId} not found: ${error.message}`);

  // An aggregator link (Apple News, RAD-88) becomes the publisher's article
  // first, so the safety check, the fetch and dedupe all see the publisher.
  let prefetched: FetchedPage | null = null;
  if (isAggregatorUrl(link.canonical_url)) {
    const resolved = await resolveAggregatorLink(service, link);
    if (resolved.outcome === 'merged') return 'merged';
    if (resolved.outcome === 'blocked') {
      // createSave only saw the aggregator's host: hold it like an unsafe link.
      const { error: holdErr } = await service.from('links').update({ status: 'held' }).eq('id', link.id);
      if (holdErr) throw new Error(holdErr.message);
      return 'done';
    }
    // Nothing to resolve: reuse the aggregator page instead of fetching it again.
    if (resolved.outcome === 'unresolved') prefetched = resolved.page;
  }

  // Safe Browsing check (PLAN.md §9), when a key is configured: held links
  // never surface in groups.
  if (await isUnsafeUrl(link.canonical_url)) {
    const { error: holdErr } = await service
      .from('links')
      .update({ status: 'held' })
      .eq('id', link.id);
    if (holdErr) throw new Error(holdErr.message);
    return 'done';
  }

  const page = prefetched ?? (await fetchPage(link.canonical_url));
  if (page.challenged) {
    // Keep what we can tell from the URL so the save still reads well, and
    // note why, so the card can say so instead of offering a retry. The link
    // stays 'failed', never 'ready': it may be members-only.
    const readingFields = await readingLinkFields(
      link.canonical_url,
      paywallFromFetch(page.status, true),
      link.metadata
    );
    const { error: noteErr } = await service
      .from('links')
      .update({
        source: sourceForUrl(link.canonical_url),
        title: link.title || titleFromUrl(link.canonical_url),
        metadata: { fetchBlocked: 'challenge', fetchedFrom: page.finalUrl, ...readingFields },
        status: 'failed',
      })
      .eq('id', link.id);
    if (noteErr) throw new Error(noteErr.message);
    throw new FetchChallengedError(`Fetch was challenged by bot protection (${page.status})`);
  }
  if (page.status >= 400) {
    // Paywalled sites often refuse RadarBot outright (NYT, The Atlantic). The
    // fetch has failed, but archive snapshots can still be found and kept.
    const readingFields = await readingLinkFields(
      link.canonical_url,
      paywallFromFetch(page.status, false),
      link.metadata
    );
    if (Object.keys(readingFields).length > 0) {
      const { error: noteErr } = await service
        .from('links')
        .update({ metadata: { ...asRecord(link.metadata), ...readingFields } })
        .eq('id', link.id);
      if (noteErr) console.warn(`couldn't store archive check for ${link.canonical_url}:`, noteErr.message);
    }
    throw new Error(`Fetch returned ${page.status}`);
  }

  // The fetched page may declare a different canonical URL. If a Link already
  // exists there, merge this stub into it instead of archiving twice.
  const trueCanonical = canonicalUrlFor(page.finalUrl, page.html);
  if (trueCanonical !== link.canonical_url) {
    if ((await moveLink(service, link.id, trueCanonical)) === 'merged') return 'merged';
  }

  // Non-HTML (PDFs, images): keep the link, note the type, no text archive.
  if (!page.html) {
    const { error: upErr } = await service
      .from('links')
      .update({
        source: sourceForUrl(trueCanonical),
        title: titleFromUrl(trueCanonical),
        metadata: { contentType: page.contentType },
        status: 'ready',
        archived_at: new Date().toISOString(),
      })
      .eq('id', link.id);
    if (upErr) throw new Error(upErr.message);
    return 'done';
  }

  const og = extractOpenGraph(page.html);
  const { document } = parseHTML(page.html);
  const docTitle = document.querySelector('title')?.textContent?.trim() ?? null;
  const article = new Readability(document as unknown as Document, {
    charThreshold: 100,
  }).parse();

  const oembed = await fetchYouTubeOembed(trueCanonical);

  const pageTitle = (
    oembed?.title ||
    article?.title ||
    og.title ||
    docTitle ||
    link.title ||
    titleFromUrl(trueCanonical)
  ).slice(0, 500);
  let fullText = (article?.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_TEXT_CHARS);
  const lead = (article?.excerpt || og.description || fullText.slice(0, 400)).trim().slice(0, 1000);
  const snapshot = (article?.content ?? '').slice(0, MAX_SNAPSHOT_CHARS) || null;

  const source = sourceForUrl(trueCanonical, { authorName: oembed?.authorName ?? null });

  // Asked alongside categorization; never throws, and gives up after a few seconds.
  const readingFieldsPending = readingLinkFields(trueCanonical, paywallFromHtml(page.html), link.metadata);

  let embedding: number[] | null = null;
  let categoryId: number | null = null;
  try {
    // The page's own title, even when a short one replaces it below: a long
    // caption says more about the page than its summary.
    const result = await embedAndCategorize(service, pageTitle, lead);
    embedding = result.embedding;
    categoryId = result.categoryId;
  } catch (err) {
    // Categorization is enrichment, not archival — never fail the job on it.
    console.warn(`categorization failed for ${trueCanonical}:`, err);
  }

  // A caption-length title gets a short one that says what the page is
  // about (RAD-85). The page's own title stays in metadata.originalTitle,
  // and goes at the top of the archived text when that doesn't have it, so
  // keyword search, export and the reader view still have the caption.
  let title = pageTitle;
  if (needsShortTitle(pageTitle)) {
    const short = cleanShortTitle(await shortTitleWithLlm(pageTitle, lead), pageTitle);
    if (short) {
      title = short;
      if (!fullText.includes(pageTitle)) {
        fullText = `${pageTitle}\n\n${fullText}`.trim().slice(0, MAX_TEXT_CHARS);
      }
    }
  }

  const { error: updateErr } = await service
    .from('links')
    .update({
      title,
      source,
      lead_text: lead || null,
      full_text: fullText || null,
      html_snapshot: snapshot,
      metadata: {
        originalTitle: title !== pageTitle ? pageTitle : null,
        byline: article?.byline ?? null,
        siteName: article?.siteName ?? og.siteName,
        excerpt: article?.excerpt ?? null,
        contentType: page.contentType,
        fetchedFrom: page.finalUrl,
        image: og.image ?? oembed?.thumbnailUrl ?? null,
        ogType: og.type,
        price: og.price,
        currency: og.currency,
        ...(await readingFieldsPending),
      },
      // The shell page has no og:type, so oEmbed presence is the video signal.
      kind: oembed && og.kind === 'article' ? 'video' : og.kind,
      embedding,
      category_id: categoryId,
      status: 'ready',
      archived_at: new Date().toISOString(),
    })
    .eq('id', link.id);
  if (updateErr) throw new Error(updateErr.message);
  return 'done';
}

/**
 * For a likely paywall, look for archive snapshots of the article (RAD-89)
 * and return the metadata fields to store: `paywall` and `archives`. Empty
 * when the feature is off or the article doesn't look paywalled, so its URL
 * isn't sent anywhere. Never throws.
 */
async function readingLinkFields(
  url: string,
  paywall: PaywallSignal | null,
  metadata: unknown
): Promise<Record<string, unknown>> {
  if (!paywall || !readingLinksEnabled()) return {};
  const previous = archiveCheckFromMetadata(metadata);
  // A retry of the same job (a 403 is retried) reuses the last answer.
  const recent = previous && Date.now() - Date.parse(previous.checkedAt) < RECENT_ARCHIVE_CHECK_MS;
  const archives = recent ? previous : await checkArchives(url, { previous });
  return { paywall, archives };
}

/**
 * Ask the archives again about paywalled articles that had no snapshot yet
 * (RAD-89). `archives.recheckAfter` backs off and ends after a few tries.
 * Returns how many links were checked.
 */
async function recheckArchiveSnapshots(service: SupabaseClient, limit: number): Promise<number> {
  const { data: due, error } = await service
    .from('links')
    .select('id, canonical_url, metadata')
    .lte('metadata->archives->>recheckAfter', new Date().toISOString())
    .neq('status', 'held')
    .order('first_seen_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error(`Recheck read failed: ${error.message}`);

  let rechecked = 0;
  for (const row of due ?? []) {
    const previous = archiveCheckFromMetadata(row.metadata);
    if (!previous) continue;
    const archives = await checkArchives(row.canonical_url, { previous });
    // Only the archives key changes; the rest of the metadata is as read.
    const { error: upErr } = await service
      .from('links')
      .update({ metadata: { ...asRecord(row.metadata), archives } })
      .eq('id', row.id);
    if (upErr) throw new Error(upErr.message);
    rechecked++;
  }
  return rechecked;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Point a Link at a new canonical URL. If another Link already has that URL,
 * merge this one into it instead (its saves move over) and report 'merged'.
 */
async function moveLink(
  service: SupabaseClient,
  linkId: string,
  canonicalUrl: string
): Promise<'moved' | 'merged'> {
  const { data: existing } = await service
    .from('links')
    .select('id')
    .eq('canonical_url', canonicalUrl)
    .neq('id', linkId)
    .maybeSingle();
  if (existing) {
    const { error: mergeErr } = await service.rpc('merge_links', {
      old_id: linkId,
      new_id: existing.id,
    });
    if (mergeErr) throw new Error(`Merge failed: ${mergeErr.message}`);
    return 'merged';
  }
  const { error: renameErr } = await service
    .from('links')
    .update({ canonical_url: canonicalUrl })
    .eq('id', linkId);
  // A unique violation here means someone created the target mid-flight;
  // retry on the next run will take the merge path.
  if (renameErr) throw new Error(`Canonical update failed: ${renameErr.message}`);
  return 'moved';
}

/**
 * Swap an aggregator link for the publisher's article it points at (RAD-88),
 * updating `link` in place. The saves keep the aggregator URL as their
 * original_url. When the aggregator's page names no publisher URL (an Apple
 * News+ story with no web version), the link is left as it is.
 */
async function resolveAggregatorLink(
  service: SupabaseClient,
  link: { id: string; canonical_url: string; title: string | null }
): Promise<{ outcome: 'resolved' | 'merged' | 'blocked' } | { outcome: 'unresolved'; page: FetchedPage }> {
  const wrapper = await fetchPage(link.canonical_url);
  const target = aggregatorTarget(wrapper.finalUrl, wrapper.html);
  if (!target) return { outcome: 'unresolved', page: wrapper };

  let canonicalUrl: string;
  try {
    canonicalUrl = normalizeUrl(unwrapAmpCacheUrl(target));
  } catch {
    return { outcome: 'unresolved', page: wrapper };
  }

  const { data: blocked } = await service
    .from('blocked_hosts')
    .select('host')
    .eq('host', new URL(canonicalUrl).hostname)
    .maybeSingle();
  if (blocked) return { outcome: 'blocked' };

  if ((await moveLink(service, link.id, canonicalUrl)) === 'merged') return { outcome: 'merged' };
  link.canonical_url = canonicalUrl;

  // The aggregator's page carries the article's title. Keep it as the title
  // until the publisher's page gives a better one, so the save still reads
  // well if the publisher blocks our fetch.
  const title = link.title || titleTag(wrapper.html);
  const { error: upErr } = await service
    .from('links')
    .update({ source: sourceForUrl(canonicalUrl), title })
    .eq('id', link.id);
  if (upErr) throw new Error(upErr.message);
  link.title = title;
  return { outcome: 'resolved' };
}

function titleTag(html: string | null): string | null {
  const match = html?.match(/<title[^>]*>([^<]*)<\/title>/i);
  const title = match ? decodeHtmlEntities(match[1]).trim() : '';
  return title ? title.slice(0, 500) : null;
}

async function isUnsafeUrl(url: string): Promise<boolean> {
  const key = import.meta.env.SAFE_BROWSING_API_KEY;
  if (!key) return false;
  try {
    const res = await fetch(
      `https://safebrowsing.googleapis.com/v4/threatMatches:find?key=${key}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({
          client: { clientId: 'radar', clientVersion: '0.1' },
          threatInfo: {
            threatTypes: ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE'],
            platformTypes: ['ANY_PLATFORM'],
            threatEntryTypes: ['URL'],
            threatEntries: [{ url }],
          },
        }),
      }
    );
    if (!res.ok) return false; // fail open: our own archive copy is the risk surface, not others'
    const json = (await res.json()) as { matches?: unknown[] };
    return (json.matches?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

interface YouTubeOembed {
  title: string | null;
  authorName: string | null;
  thumbnailUrl: string | null;
}

/**
 * YouTube serves datacenter IPs a generic shell page (title "- YouTube",
 * no og tags), so the fetched HTML is useless there. oEmbed is keyless,
 * bot-friendly, and carries the real title, channel, and thumbnail.
 */
async function fetchYouTubeOembed(canonicalUrl: string): Promise<YouTubeOembed | null> {
  const host = new URL(canonicalUrl).hostname.replace(/^www\./, '');
  if (host !== 'youtube.com' && host !== 'm.youtube.com' && host !== 'youtu.be') return null;
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(canonicalUrl)}`,
      { signal: AbortSignal.timeout(5000) }
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      title?: string;
      author_name?: string;
      thumbnail_url?: string;
    };
    return {
      title: json.title ?? null,
      authorName: json.author_name ?? null,
      thumbnailUrl: json.thumbnail_url ?? null,
    };
  } catch {
    return null;
  }
}

function titleFromUrl(url: string): string {
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./, '') + decodeURIComponent(u.pathname);
  } catch {
    return url;
  }
}
