/**
 * Publisher gift links (RAD-90). A subscriber can hand out a link that lets
 * anyone read one paywalled article. It is the article's URL plus a token
 * (and sometimes share-tracking params that only come with it).
 *
 * Radar files a gift share under the article's plain URL, so it dedupes with
 * a plain share of the same article; canonicalize.ts strips these params.
 * The full gift link stays on the save (`saves.original_url`), and
 * giftLinkPublisher() lets the "other ways to read" list label it.
 *
 * Every pattern here was checked against gift links people published.
 * The token can identify the subscriber who made the link (Bloomberg's
 * carries an account id), which the privacy page says.
 */
interface GiftLinkPattern {
  publisher: string;
  /** Registrable hosts; subdomains match too. */
  hosts: string[];
  /** The param whose presence makes a URL a gift link. Lowercase. */
  giftParam: string;
  /** Params to strip when canonicalizing: the gift param plus share params
   * that come with it. Lowercase; matched case-insensitively. */
  strip: string[];
}

export const GIFT_LINK_PATTERNS: readonly GiftLinkPattern[] = [
  // ?unlocked_article_code=1.xxx.xxxx.xxxxxxxx, also on The Athletic
  // (nytimes.com/athletic/…).
  { publisher: 'The New York Times', hosts: ['nytimes.com'], giftParam: 'unlocked_article_code', strip: ['unlocked_article_code'] },
  // ?pwapi_token=<JWT whose payload says "reason":"gift">.
  { publisher: 'The Washington Post', hosts: ['washingtonpost.com'], giftParam: 'pwapi_token', strip: ['pwapi_token'] },
  // ?gift=<43-char token>&utm_…
  { publisher: 'The Atlantic', hosts: ['theatlantic.com'], giftParam: 'gift', strip: ['gift'] },
  // ?st=<6-char code>&reflink=desktopwebshare_permalink (or article_copyURL_share, …).
  { publisher: 'The Wall Street Journal', hosts: ['wsj.com'], giftParam: 'st', strip: ['st', 'reflink'] },
  // ?accessToken=<JWT whose payload says "source":"SubscriberGiftedArticle">.
  { publisher: 'Bloomberg', hosts: ['bloomberg.com'], giftParam: 'accesstoken', strip: ['accesstoken'] },
  // ?accessToken=…&sharetype=gift&token=<uuid>. A plain FT share carries
  // shareType=nongift, so sharetype alone doesn't make a gift.
  { publisher: 'Financial Times', hosts: ['ft.com'], giftParam: 'accesstoken', strip: ['accesstoken', 'sharetype', 'token'] },
  // ?giftId=<uuid or base64 uuid>&utm_campaign=gifted_article
  { publisher: 'The Economist', hosts: ['economist.com'], giftParam: 'giftid', strip: ['giftid'] },
];

function hostMatches(host: string, suffix: string): boolean {
  return host === suffix || host.endsWith('.' + suffix);
}

function patternForHost(host: string): GiftLinkPattern | undefined {
  const h = host.toLowerCase();
  return GIFT_LINK_PATTERNS.find((p) => p.hosts.some((s) => hostMatches(h, s)));
}

/** True when canonicalizing should drop this param as part of a gift link. */
export function isGiftParam(name: string, host: string): boolean {
  return patternForHost(host)?.strip.includes(name.toLowerCase()) ?? false;
}

/**
 * The publisher whose gift link this is ("The New York Times"), or null when
 * the URL isn't a recognized gift link (or isn't a URL).
 */
export function giftLinkPublisher(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  const pattern = patternForHost(parsed.hostname);
  if (!pattern) return null;
  for (const [name, value] of parsed.searchParams) {
    if (name.toLowerCase() === pattern.giftParam && value) return pattern.publisher;
  }
  return null;
}

/** True when the URL is a recognized publisher gift link. */
export function isGiftLink(url: string): boolean {
  return giftLinkPublisher(url) !== null;
}

/**
 * The URL with any gift params removed and everything else as it was. For
 * storing a fetched URL where other people can see it.
 */
export function withoutGiftParams(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const names = [...new Set([...parsed.searchParams.keys()])];
  const drop = names.filter((n) => isGiftParam(n, parsed.hostname));
  if (!drop.length) return url;
  for (const n of drop) parsed.searchParams.delete(n);
  return parsed.toString();
}
