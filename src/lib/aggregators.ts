import { decodeHtmlEntities } from './htmlEntities';

/**
 * News aggregators (RAD-88): services like Apple News hand out their own
 * link for a publisher's article. Radar saves the publisher's URL instead, so
 * an aggregator share and a direct share of the same article are one Link,
 * and people without the aggregator can open it. The aggregator link itself
 * stays on the save (`saves.original_url`).
 *
 * Each aggregator is one resolver: which hosts it owns, and how to find the
 * publisher's URL in the page it serves. Pure and regex-based, like
 * extractCanonicalHref: these run on untrusted pages.
 */
interface AggregatorResolver {
  name: string;
  hosts: string[];
  /** The publisher's article URL in the aggregator's page, or null. */
  findTarget(html: string, pageUrl: string): string | null;
}

const RESOLVERS: AggregatorResolver[] = [
  {
    // apple.news/A… serves a small page that sends browsers on with
    // redirectToUrlAfterTimeout("…") and offers a "Click here" link to the
    // same URL. No HTTP redirect, no rel="canonical". Apple News+ stories
    // with no web version have neither, and stay as they are.
    name: 'Apple News',
    hosts: ['apple.news'],
    findTarget(html, pageUrl) {
      const script = html.match(/redirectToUrl(?:AfterTimeout)?\(\s*("(?:[^"\\]|\\.)*")/);
      if (script) {
        const url = publisherUrl(parseJsString(script[1]), pageUrl, this.hosts);
        if (url) return url;
      }
      const link = html.match(/<a\b[^>]*\bhref\s*=\s*"([^"]*)"[^>]*>\s*<span\b[^>]*\bclass\s*=\s*"click-here"/i);
      if (link) return publisherUrl(decodeHtmlEntities(link[1]), pageUrl, this.hosts);
      return null;
    },
  },
];

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

function resolverFor(url: string): AggregatorResolver | null {
  const host = hostOf(url);
  if (!host) return null;
  return RESOLVERS.find((r) => r.hosts.some((h) => host === h || host.endsWith('.' + h))) ?? null;
}

/** True when the URL belongs to a known news aggregator. */
export function isAggregatorUrl(url: string): boolean {
  return resolverFor(url) !== null;
}

/** The aggregator's display name ("Apple News"), or null. */
export function aggregatorName(url: string): string | null {
  return resolverFor(url)?.name ?? null;
}

/**
 * The publisher URL inside an aggregator's page, or null when the page isn't
 * from a known aggregator or doesn't name one. Never returns a URL on the
 * aggregator's own hosts or a non-http(s) URL.
 */
export function aggregatorTarget(pageUrl: string, html: string | null): string | null {
  if (!html) return null;
  const resolver = resolverFor(pageUrl);
  if (!resolver) return null;
  return resolver.findTarget(html, pageUrl);
}

function parseJsString(literal: string): string | null {
  try {
    const value: unknown = JSON.parse(literal);
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

function publisherUrl(raw: string | null, pageUrl: string, ownHosts: string[]): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw.trim(), pageUrl);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (ownHosts.some((h) => host === h || host.endsWith('.' + h))) return null;
  return url.toString();
}
