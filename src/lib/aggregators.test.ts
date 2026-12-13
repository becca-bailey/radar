import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { aggregatorName, aggregatorTarget, isAggregatorUrl } from './aggregators';

// Fetched from https://apple.news/AArdKANhNR7KKXjwoNe9i-g on 2026-12-13.
const appleNewsPage = readFileSync(new URL('./__fixtures__/apple-news-ars-technica.html', import.meta.url), 'utf8');
const ARS = 'https://arstechnica.com/tech-policy/2020/10/googles-supreme-court-faceoff-with-oracle-was-a-disaster-for-google/';
const APPLE = 'https://apple.news/AArdKANhNR7KKXjwoNe9i-g';

describe('isAggregatorUrl', () => {
  it('knows Apple News links', () => {
    expect(isAggregatorUrl(APPLE)).toBe(true);
    expect(aggregatorName(APPLE)).toBe('Apple News');
  });

  it('leaves other sites and junk alone', () => {
    expect(isAggregatorUrl(ARS)).toBe(false);
    expect(isAggregatorUrl('https://notapple.news/x')).toBe(false);
    expect(isAggregatorUrl('not a url')).toBe(false);
  });
});

describe('aggregatorTarget', () => {
  it('finds the publisher URL in a real Apple News page', () => {
    expect(aggregatorTarget(APPLE, appleNewsPage)).toBe(ARS);
  });

  it('falls back to the "Click here" link when the script is missing', () => {
    const html = `<p><a href="https://example.com/a?x=1&amp;y=2"><span class="click-here">Click here</span></a></p>`;
    expect(aggregatorTarget(APPLE, html)).toBe('https://example.com/a?x=1&y=2');
  });

  it('decodes escapes in the script string', () => {
    const html = `<script>redirectToUrlAfterTimeout("https:\\/\\/example.com\\/a?b=1\\u0026c=2", 0);</script>`;
    expect(aggregatorTarget(APPLE, html)).toBe('https://example.com/a?b=1&c=2');
  });

  it('returns null for an Apple News+ story with no web version', () => {
    const html = `<title>A magazine story</title><h1>Opening story…</h1>`;
    expect(aggregatorTarget(APPLE, html)).toBeNull();
  });

  it('never returns a link back to Apple News or a non-web scheme', () => {
    expect(aggregatorTarget(APPLE, `<script>redirectToUrl("https://apple.news/Aother");</script>`)).toBeNull();
    expect(aggregatorTarget(APPLE, `<script>redirectToUrl("javascript:alert(1)");</script>`)).toBeNull();
    expect(aggregatorTarget(APPLE, `<script>redirectToUrl("applenews:///Ax");</script>`)).toBeNull();
  });

  it('ignores pages that are not from an aggregator', () => {
    expect(aggregatorTarget(ARS, appleNewsPage)).toBeNull();
    expect(aggregatorTarget(APPLE, null)).toBeNull();
  });
});
