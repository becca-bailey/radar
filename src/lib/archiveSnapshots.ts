/**
 * Third-party archive snapshots of an article (RAD-89): does the Wayback
 * Machine or archive.today already hold a readable copy? Radar only links to
 * snapshots that exist. It never asks either service to make one (RAD-92).
 *
 * Only likely paywalls are checked (see paywall.ts), so only those article
 * URLs go to the Internet Archive and archive.today. Ingest marks them as
 * due (pendingArchiveCheck) and a sweep after each ingest run asks, so a
 * slow archive never holds up an ingest job. Every check is best effort: a
 * timeout, a bot challenge or an odd answer means "unknown", never an error.
 *
 * Verified by hand on 2026-12-13 against The Atlantic, The Verge and a
 * Substack paid post:
 * - Wayback's availability API reports the newest capture whatever its
 *   status (The Atlantic's were 204, 402 and 403 paywall pages), so the CDX
 *   API is asked for the newest capture that returned 200.
 * - archive.today/newest/<url> answers 302 to the newest snapshot, or 404
 *   when there is none. archive.ph and archive.is answered with a CAPTCHA;
 *   that, or anything else, is "unknown". The URL goes in raw: escaping its
 *   "?" as %3F finds nothing.
 */

export type SnapshotResult =
  | { state: 'found'; url: string; capturedAt: string }
  | { state: 'none' }
  | { state: 'unknown' };

/** What's stored in `links.metadata.archives`. */
export interface ArchiveCheck {
  /** The article URL asked about. */
  url: string;
  /** When the services were last asked, or null before the first time. */
  checkedAt: string | null;
  /** How many times they've been asked for this article. */
  checks: number;
  /** When to ask again, or null when there's nothing left to find out. */
  recheckAfter: string | null;
  wayback: SnapshotResult;
  archiveToday: SnapshotResult;
}

export interface CheckArchivesOptions {
  fetchImpl?: typeof fetch;
  /** Per-service limit; both services are asked at once. */
  timeoutMs?: number;
  now?: Date;
  /** The previous check, so a snapshot found before isn't lost to a timeout. */
  previous?: ArchiveCheck | null;
}

const USER_AGENT = 'RadarBot/0.1 (link archiver; saves pages its users asked it to save)';
const DEFAULT_TIMEOUT_MS = 4000;
const ARCHIVE_TODAY_HOSTS = ['archive.today', 'archive.ph', 'archive.is', 'archive.li', 'archive.vn', 'archive.md', 'archive.fo'];
/** Days to wait after the 1st, 2nd and 3rd check before asking again. */
const RECHECK_DAYS = [1, 3, 7];

/**
 * Whether an article URL may be sent to the archives at all. A query string
 * or user info can carry a token (a signed link, a gift link, a session) that
 * shouldn't go to a third party, so those URLs are never sent. Canonical
 * article URLs rarely keep a query string: tracking params are stripped.
 */
export function isArchivableUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
    !parsed.username &&
    !parsed.password &&
    !parsed.search &&
    !url.includes('?')
  );
}

/** The CDX query for the newest capture of `url` that returned 200. */
export function waybackCdxRequestUrl(url: string): string {
  const params = new URLSearchParams({
    url,
    output: 'json',
    fl: 'timestamp,original',
    filter: 'statuscode:200',
    limit: '-1',
    fastLatest: 'true',
  });
  return `https://web.archive.org/cdx/search/cdx?${params}`;
}

/** Reads a CDX answer: a header row, then at most one [timestamp, original]. */
export function parseWaybackCdx(body: unknown, url: string, now = new Date()): SnapshotResult {
  if (!Array.isArray(body)) return { state: 'unknown' };
  if (body.length === 0) return { state: 'none' };
  const row = body[body.length - 1];
  if (body.length < 2 || !Array.isArray(row)) return { state: 'none' };
  const [timestamp, original] = row;
  const capturedAt = typeof timestamp === 'string' ? timestampToIso(timestamp, now) : null;
  if (!capturedAt) return { state: 'unknown' };
  const target = typeof original === 'string' && /^https?:\/\//i.test(original) ? original : url;
  return { state: 'found', url: `https://web.archive.org/web/${timestamp}/${target}`, capturedAt };
}

/** archive.today's "newest snapshot" address. The URL is appended raw. */
export function archiveTodayRequestUrl(url: string): string {
  return `https://archive.today/newest/${url}`;
}

/** Reads archive.today's answer to /newest/<url>, fetched without following redirects. */
export function parseArchiveTodayResponse(
  status: number,
  location: string | null,
  now = new Date()
): SnapshotResult {
  if (status === 404) return { state: 'none' };
  if (status < 300 || status >= 400 || !location) return { state: 'unknown' };
  let snapshot: URL;
  try {
    snapshot = new URL(location, 'https://archive.today/');
  } catch {
    return { state: 'unknown' };
  }
  if (snapshot.protocol !== 'https:' || !ARCHIVE_TODAY_HOSTS.includes(snapshot.hostname)) {
    return { state: 'unknown' };
  }
  const match = snapshot.pathname.match(/^\/(\d{14})\//);
  const capturedAt = match ? timestampToIso(match[1], now) : null;
  // Its homepage capture of nytimes.com redirected to a 2030 timestamp: a
  // placeholder, not a snapshot. Anything not dated in the past is unknown.
  if (!capturedAt) return { state: 'unknown' };
  return { state: 'found', url: snapshot.toString(), capturedAt };
}

/**
 * Ask both services about `url` at once. Never throws and never takes much
 * longer than `timeoutMs`.
 */
export async function checkArchives(url: string, options: CheckArchivesOptions = {}): Promise<ArchiveCheck> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = options.now ?? new Date();

  const ask = async (
    request: string,
    read: (res: Response) => Promise<SnapshotResult>
  ): Promise<SnapshotResult> => {
    try {
      const res = await fetchImpl(request, {
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'User-Agent': USER_AGENT },
      });
      try {
        return await read(res);
      } finally {
        await res.body?.cancel().catch(() => {});
      }
    } catch {
      return { state: 'unknown' };
    }
  };

  const [wayback, archiveToday] = await Promise.all([
    ask(waybackCdxRequestUrl(url), async (res) =>
      res.ok ? parseWaybackCdx(await res.json(), url, now) : { state: 'unknown' }
    ),
    ask(archiveTodayRequestUrl(url), async (res) =>
      parseArchiveTodayResponse(res.status, res.headers.get('Location'), now)
    ),
  ]);

  // A check of another URL (the link's canonical URL changed) doesn't carry over.
  const previous = options.previous?.url === url ? options.previous : null;
  return mergeArchiveCheck(previous, { url, wayback, archiveToday }, now);
}

/** A check that hasn't happened yet: due now. */
export function pendingArchiveCheck(url: string, now = new Date()): ArchiveCheck {
  return {
    url,
    checkedAt: null,
    checks: 0,
    recheckAfter: now.toISOString(),
    wayback: { state: 'unknown' },
    archiveToday: { state: 'unknown' },
  };
}

/**
 * Fold a new pair of answers into what was known. A snapshot found before
 * stays found when a service doesn't answer this time.
 */
export function mergeArchiveCheck(
  previous: ArchiveCheck | null,
  next: { url: string; wayback: SnapshotResult; archiveToday: SnapshotResult },
  now: Date
): ArchiveCheck {
  const keep = (before: SnapshotResult | undefined, after: SnapshotResult) =>
    after.state === 'unknown' && before?.state === 'found' ? before : after;
  const wayback = keep(previous?.wayback, next.wayback);
  const archiveToday = keep(previous?.archiveToday, next.archiveToday);
  const checks = (previous?.checks ?? 0) + 1;
  const bothFound = wayback.state === 'found' && archiveToday.state === 'found';
  const waitDays = RECHECK_DAYS[checks - 1];
  return {
    url: next.url,
    checkedAt: now.toISOString(),
    checks,
    recheckAfter: bothFound || waitDays === undefined ? null : new Date(now.getTime() + waitDays * 86_400_000).toISOString(),
    wayback,
    archiveToday,
  };
}

/** The stored check in a link's metadata, or null when there's none or it's malformed. */
export function archiveCheckFromMetadata(metadata: unknown): ArchiveCheck | null {
  if (!isRecord(metadata) || !isRecord(metadata.archives)) return null;
  const a = metadata.archives;
  if (typeof a.url !== 'string' || typeof a.checks !== 'number') return null;
  if (a.checkedAt !== null && typeof a.checkedAt !== 'string') return null;
  if (a.recheckAfter !== null && typeof a.recheckAfter !== 'string') return null;
  return {
    url: a.url,
    checkedAt: a.checkedAt,
    checks: a.checks,
    recheckAfter: a.recheckAfter,
    wayback: snapshotFrom(a.wayback),
    archiveToday: snapshotFrom(a.archiveToday),
  };
}

function snapshotFrom(value: unknown): SnapshotResult {
  if (!isRecord(value)) return { state: 'unknown' };
  if (value.state === 'none') return { state: 'none' };
  if (
    value.state === 'found' &&
    typeof value.url === 'string' &&
    /^https:\/\//.test(value.url) &&
    typeof value.capturedAt === 'string'
  ) {
    return { state: 'found', url: value.url, capturedAt: value.capturedAt };
  }
  return { state: 'unknown' };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** "20261212020311" → ISO time, or null when malformed or not in the past. */
function timestampToIso(timestamp: string, now: Date): string | null {
  const m = timestamp.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (Number.isNaN(date.getTime()) || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  if (date.getTime() > now.getTime() + 60 * 60_000) return null;
  return date.toISOString();
}
