import { describe, expect, it } from 'vitest';
import {
  archiveCheckFromMetadata,
  archiveTodayRequestUrl,
  checkArchives,
  isArchivableUrl,
  mergeArchiveCheck,
  parseArchiveTodayResponse,
  parseWaybackCdx,
  pendingArchiveCheck,
  waybackCdxRequestUrl,
  type ArchiveCheck,
} from './archiveSnapshots';

const NOW = new Date('2026-12-13T21:00:00Z');
const ARTICLE = 'https://www.slowboring.com/p/the-case-for-yglesias-bashing';
const QUERY_URL = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

describe('isArchivableUrl', () => {
  it('allows plain article URLs', () => {
    expect(isArchivableUrl(ARTICLE)).toBe(true);
    expect(isArchivableUrl('http://example.com/a/b')).toBe(true);
  });

  it('never sends a URL that could carry a token', () => {
    expect(isArchivableUrl('https://www.nytimes.com/2026/12/01/a.html?unlocked_article_code=1.abc')).toBe(false);
    expect(isArchivableUrl('https://bucket.s3.amazonaws.com/f.pdf?X-Amz-Signature=abc')).toBe(false);
    expect(isArchivableUrl('https://example.com/a?')).toBe(false);
    expect(isArchivableUrl('https://user:pw@example.com/a')).toBe(false);
    expect(isArchivableUrl('ftp://example.com/a')).toBe(false);
    expect(isArchivableUrl('not a url')).toBe(false);
  });
});

describe('waybackCdxRequestUrl', () => {
  it('asks for the newest capture that returned 200, with the URL encoded', () => {
    const url = new URL(waybackCdxRequestUrl(QUERY_URL));
    expect(url.origin + url.pathname).toBe('https://web.archive.org/cdx/search/cdx');
    expect(url.searchParams.get('url')).toBe(QUERY_URL);
    expect(url.searchParams.get('filter')).toBe('statuscode:200');
    expect(url.searchParams.get('limit')).toBe('-1');
    expect(url.searchParams.get('fastLatest')).toBe('true');
    expect(waybackCdxRequestUrl(QUERY_URL)).toContain('url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ');
  });
});

describe('parseWaybackCdx', () => {
  // Answer for ARTICLE on 2026-12-13.
  const found = [
    ['timestamp', 'original'],
    ['20261212020311', ARTICLE],
  ];

  it('links the capture by its timestamp', () => {
    expect(parseWaybackCdx(found, ARTICLE, NOW)).toEqual({
      state: 'found',
      url: `https://web.archive.org/web/20261212020311/${ARTICLE}`,
      capturedAt: '2026-12-12T02:03:11.000Z',
    });
  });

  it('keeps the query string of the captured URL', () => {
    const body = [['timestamp', 'original'], ['20261213122822', QUERY_URL]];
    const result = parseWaybackCdx(body, QUERY_URL, NOW);
    expect(result.state === 'found' && result.url).toBe(`https://web.archive.org/web/20261213122822/${QUERY_URL}`);
  });

  it('reads an empty answer as no snapshot', () => {
    expect(parseWaybackCdx([], ARTICLE, NOW)).toEqual({ state: 'none' });
    expect(parseWaybackCdx([['timestamp', 'original']], ARTICLE, NOW)).toEqual({ state: 'none' });
  });

  it('reads anything else as unknown', () => {
    expect(parseWaybackCdx({ error: 'x' }, ARTICLE, NOW)).toEqual({ state: 'unknown' });
    expect(parseWaybackCdx([['timestamp'], ['nope', ARTICLE]], ARTICLE, NOW)).toEqual({ state: 'unknown' });
  });
});

describe('archiveTodayRequestUrl', () => {
  it('appends the URL raw: an escaped "?" finds nothing', () => {
    expect(archiveTodayRequestUrl(QUERY_URL)).toBe(`https://archive.today/newest/${QUERY_URL}`);
  });
});

describe('parseArchiveTodayResponse', () => {
  it('reads a redirect to a snapshot as found', () => {
    const location = `https://archive.today/20261212153412/${ARTICLE}`;
    expect(parseArchiveTodayResponse(302, location, NOW)).toEqual({
      state: 'found',
      url: location,
      capturedAt: '2026-12-12T15:34:12.000Z',
    });
  });

  it('reads 404 as no snapshot', () => {
    expect(parseArchiveTodayResponse(404, null, NOW)).toEqual({ state: 'none' });
  });

  it('reads a CAPTCHA page, rate limit or server error as unknown', () => {
    expect(parseArchiveTodayResponse(200, null, NOW)).toEqual({ state: 'unknown' });
    expect(parseArchiveTodayResponse(429, null, NOW)).toEqual({ state: 'unknown' });
    expect(parseArchiveTodayResponse(503, null, NOW)).toEqual({ state: 'unknown' });
  });

  it('distrusts a snapshot dated in the future', () => {
    // archive.today's answer for https://www.nytimes.com/ on 2026-12-13.
    const location = 'https://archive.today/20300604000000/http://www.nytimes.com/';
    expect(parseArchiveTodayResponse(302, location, NOW)).toEqual({ state: 'unknown' });
  });

  it('distrusts redirects anywhere but archive.today', () => {
    expect(parseArchiveTodayResponse(302, `https://evil.example/20261212153412/${ARTICLE}`, NOW)).toEqual({
      state: 'unknown',
    });
    expect(parseArchiveTodayResponse(302, 'https://archive.today/', NOW)).toEqual({ state: 'unknown' });
  });
});

function fakeFetch(routes: { wayback: () => Response; archiveToday: () => Response }): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith('https://web.archive.org/cdx/')) return routes.wayback();
    if (url.startsWith('https://archive.today/newest/')) return routes.archiveToday();
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;
}

describe('checkArchives', () => {
  it('asks both services and backs off a recheck when one has nothing', async () => {
    const check = await checkArchives(ARTICLE, {
      now: NOW,
      fetchImpl: fakeFetch({
        wayback: () => Response.json([['timestamp', 'original'], ['20261212020311', ARTICLE]]),
        archiveToday: () => new Response(null, { status: 404 }),
      }),
    });
    expect(check.wayback.state).toBe('found');
    expect(check.archiveToday).toEqual({ state: 'none' });
    expect(check.checks).toBe(1);
    expect(check.checkedAt).toBe(NOW.toISOString());
    expect(check.recheckAfter).toBe('2026-12-14T21:00:00.000Z');
  });

  it('never throws: failures and timeouts are unknown', async () => {
    const check = await checkArchives(ARTICLE, {
      now: NOW,
      timeoutMs: 20,
      fetchImpl: ((_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        })) as typeof fetch,
    });
    expect(check.wayback).toEqual({ state: 'unknown' });
    expect(check.archiveToday).toEqual({ state: 'unknown' });

    const broken = await checkArchives(ARTICLE, {
      now: NOW,
      fetchImpl: fakeFetch({
        wayback: () => new Response('not json', { status: 200 }),
        archiveToday: () => {
          throw new TypeError('network down');
        },
      }),
    });
    expect(broken.wayback).toEqual({ state: 'unknown' });
    expect(broken.archiveToday).toEqual({ state: 'unknown' });
  });
});

describe('pendingArchiveCheck', () => {
  it('is due now and knows nothing yet', () => {
    expect(pendingArchiveCheck(ARTICLE, NOW)).toEqual({
      url: ARTICLE,
      checkedAt: null,
      checks: 0,
      recheckAfter: NOW.toISOString(),
      wayback: { state: 'unknown' },
      archiveToday: { state: 'unknown' },
    });
  });
});

describe('checkArchives with a previous check', () => {
  const answers = fakeFetch({
    wayback: () => new Response(null, { status: 503 }),
    archiveToday: () => new Response(null, { status: 404 }),
  });
  const snapshot = { state: 'found' as const, url: `https://web.archive.org/web/20261212020311/${ARTICLE}`, capturedAt: '2026-12-12T02:03:11.000Z' };
  const previous = mergeArchiveCheck(null, { url: ARTICLE, wayback: snapshot, archiveToday: { state: 'none' } }, NOW);

  it('builds on it for the same URL', async () => {
    const check = await checkArchives(ARTICLE, { now: NOW, fetchImpl: answers, previous });
    expect(check.wayback).toEqual(snapshot);
    expect(check.checks).toBe(2);
  });

  it('starts over when the link’s URL changed', async () => {
    const other = 'https://www.slowboring.com/p/another-post';
    const check = await checkArchives(other, { now: NOW, fetchImpl: answers, previous });
    expect(check.url).toBe(other);
    expect(check.wayback).toEqual({ state: 'unknown' });
    expect(check.checks).toBe(1);
  });
});

describe('mergeArchiveCheck', () => {
  const found = { state: 'found' as const, url: `https://archive.today/20261212153412/${ARTICLE}`, capturedAt: '2026-12-12T15:34:12.000Z' };

  it('keeps a snapshot found before when the service doesn’t answer', () => {
    const previous = mergeArchiveCheck(null, { url: ARTICLE, wayback: { state: 'none' }, archiveToday: found }, NOW);
    const next = mergeArchiveCheck(previous, { url: ARTICLE, wayback: { state: 'none' }, archiveToday: { state: 'unknown' } }, NOW);
    expect(next.archiveToday).toEqual(found);
    expect(next.checks).toBe(2);
  });

  it('stops rechecking when both are found, or after four checks', () => {
    const wayback = { ...found, url: `https://web.archive.org/web/20261212020311/${ARTICLE}` };
    expect(mergeArchiveCheck(null, { url: ARTICLE, wayback, archiveToday: found }, NOW).recheckAfter).toBeNull();

    let check: ArchiveCheck | null = null;
    const after: (string | null)[] = [];
    for (let i = 0; i < 4; i++) {
      check = mergeArchiveCheck(check, { url: ARTICLE, wayback: { state: 'none' }, archiveToday: { state: 'unknown' } }, NOW);
      after.push(check.recheckAfter);
    }
    expect(after).toEqual([
      '2026-12-14T21:00:00.000Z',
      '2026-12-16T21:00:00.000Z',
      '2026-12-20T21:00:00.000Z',
      null,
    ]);
  });
});

describe('archiveCheckFromMetadata', () => {
  it('round-trips a stored check', () => {
    const check = mergeArchiveCheck(null, { url: ARTICLE, wayback: { state: 'none' }, archiveToday: { state: 'unknown' } }, NOW);
    expect(archiveCheckFromMetadata(JSON.parse(JSON.stringify({ image: null, archives: check })))).toEqual(check);
    const pending = pendingArchiveCheck(ARTICLE, NOW);
    expect(archiveCheckFromMetadata({ archives: pending })).toEqual(pending);
  });

  it('ignores missing or malformed data', () => {
    expect(archiveCheckFromMetadata(null)).toBeNull();
    expect(archiveCheckFromMetadata({})).toBeNull();
    expect(archiveCheckFromMetadata({ archives: { checkedAt: 1 } })).toBeNull();
    const check = archiveCheckFromMetadata({
      archives: {
        url: ARTICLE,
        checkedAt: NOW.toISOString(),
        checks: 1,
        recheckAfter: null,
        wayback: { state: 'found', url: 'javascript:alert(1)', capturedAt: 'x' },
        archiveToday: 'nope',
      },
    });
    expect(check?.wayback).toEqual({ state: 'unknown' });
    expect(check?.archiveToday).toEqual({ state: 'unknown' });
  });
});
