import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { paywallFromFetch, paywallFromHtml } from './paywall';

// The JSON-LD blocks only, fetched by RadarBot on 2026-12-13 from:
// - https://www.theverge.com/entertainment/1055235/best-albums-of-2026
// - https://www.theverge.com/tech/1051683/boox-picco-e-ink-reader-crosspoint-reader-epub-ebook-hands-on
// - https://www.slowboring.com/p/sunday-thread-mailbag-acb (paid subscribers only)
// - https://www.slowboring.com/p/the-good-news-on-health-care-costs (free)
const fixture = (name: string) => readFileSync(new URL(`./__fixtures__/${name}.html`, import.meta.url), 'utf8');

describe('paywallFromHtml', () => {
  it('finds the schema.org marker on real paywalled pages', () => {
    expect(paywallFromHtml(fixture('jsonld-verge-paywalled'))).toBe('marked');
    expect(paywallFromHtml(fixture('jsonld-substack-paid'))).toBe('marked');
  });

  it('leaves free pages alone, whether they say true or nothing', () => {
    expect(paywallFromHtml(fixture('jsonld-verge-free'))).toBeNull();
    expect(paywallFromHtml(fixture('jsonld-substack-free'))).toBeNull();
  });

  it('reads the string form and @graph', () => {
    const html = `<script type="application/ld+json">{"@graph":[{"@type":"WebPage"},{"@type":"NewsArticle","isAccessibleForFree":"False"}]}</script>`;
    expect(paywallFromHtml(html)).toBe('marked');
    const array = `<script type='application/ld+json'>[{"@type":"NewsArticle","isAccessibleForFree":"false"}]</script>`;
    expect(paywallFromHtml(array)).toBe('marked');
  });

  it('skips broken JSON and pages without JSON-LD', () => {
    expect(paywallFromHtml('<script type="application/ld+json">{nope</script>')).toBeNull();
    expect(paywallFromHtml('<p>"isAccessibleForFree": false</p>')).toBeNull();
    expect(paywallFromHtml(null)).toBeNull();
  });
});

describe('paywallFromFetch', () => {
  it('counts a bot challenge or a refusal', () => {
    expect(paywallFromFetch(403, true)).toBe('challenge');
    expect(paywallFromFetch(403, false)).toBe('refused');
    expect(paywallFromFetch(401, false)).toBe('refused');
    expect(paywallFromFetch(402, false)).toBe('refused');
  });

  it('ignores other answers', () => {
    expect(paywallFromFetch(200, false)).toBeNull();
    expect(paywallFromFetch(404, false)).toBeNull();
    expect(paywallFromFetch(500, false)).toBeNull();
  });
});
