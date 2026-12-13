import { describe, expect, it } from 'vitest';
import { mergeArchiveCheck } from './archiveSnapshots';
import { readingLinks, saveUrls } from './readingLinks';

const ARS = 'https://arstechnica.com/tech-policy/2020/10/googles-supreme-court-faceoff-with-oracle-was-a-disaster-for-google/';
const APPLE = 'https://apple.news/AArdKANhNR7KKXjwoNe9i-g';
const NOW = new Date('2026-12-13T21:00:00Z');

const wayback = {
  state: 'found' as const,
  url: `https://web.archive.org/web/20261212020311/${ARS}`,
  capturedAt: '2026-12-12T02:03:11.000Z',
};
const archiveToday = {
  state: 'found' as const,
  url: `https://archive.today/20261212153412/${ARS}`,
  capturedAt: '2026-12-12T15:34:12.000Z',
};

describe('readingLinks', () => {
  it('is just the original when nothing else is known', () => {
    expect(readingLinks({ canonical_url: ARS, metadata: {} }, [{ urls: [ARS] }])).toEqual([
      { kind: 'original', label: 'Original', url: ARS },
    ]);
  });

  it('adds the Apple News link a save came from', () => {
    expect(readingLinks({ canonical_url: ARS }, [{ urls: [ARS] }, { urls: [APPLE] }])).toEqual([
      { kind: 'original', label: 'Original', url: ARS },
      { kind: 'aggregator', label: 'Apple News', url: APPLE },
    ]);
  });

  it('lists one link per aggregator, from any URL a save has', () => {
    const other = 'https://apple.news/AnotherArticleId';
    const links = readingLinks({ canonical_url: ARS }, [{ urls: [ARS, APPLE] }, { urls: [other] }]);
    expect(links.map((l) => l.url)).toEqual([ARS, APPLE]);
  });

  it('lists archive snapshots only when one was found', () => {
    const metadata = { archives: mergeArchiveCheck(null, { url: ARS, wayback, archiveToday }, NOW) };
    expect(readingLinks({ canonical_url: ARS, metadata }, [])).toEqual([
      { kind: 'original', label: 'Original', url: ARS },
      { kind: 'archive-today', label: 'archive.today', url: archiveToday.url, capturedAt: archiveToday.capturedAt },
      { kind: 'wayback', label: 'Wayback Machine', url: wayback.url, capturedAt: wayback.capturedAt },
    ]);

    const nothing = { archives: mergeArchiveCheck(null, { url: ARS, wayback: { state: 'none' }, archiveToday: { state: 'unknown' } }, NOW) };
    expect(readingLinks({ canonical_url: ARS, metadata: nothing }, [])).toHaveLength(1);
  });

  it('ignores malformed metadata', () => {
    expect(readingLinks({ canonical_url: ARS, metadata: 'junk' }, [])).toHaveLength(1);
    expect(readingLinks({ canonical_url: ARS, metadata: { archives: [] } }, [])).toHaveLength(1);
  });
});

describe('saveUrls', () => {
  it('is the URL the save was shared as', () => {
    expect(saveUrls({ original_url: APPLE })).toEqual([APPLE]);
  });
});
