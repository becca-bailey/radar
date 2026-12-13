/**
 * Is this article likely behind a paywall (RAD-89)? Only likely paywalls get
 * their archive snapshots checked, so other article URLs never go to the
 * archive services. Stored as `links.metadata.paywall`.
 *
 * - 'marked': the page's schema.org JSON-LD says isAccessibleForFree: false.
 *   The Verge and Substack paid posts do; their free pages say true or
 *   nothing.
 * - 'challenge': bot protection answered instead of the site.
 * - 'refused': the site answered RadarBot with 401, 402 or 403, as The
 *   New York Times and The Atlantic do.
 */
export type PaywallSignal = 'marked' | 'challenge' | 'refused';

/** The signal from how the fetch went, before reading the page. */
export function paywallFromFetch(status: number, challenged: boolean): PaywallSignal | null {
  if (challenged) return 'challenge';
  if (status === 401 || status === 402 || status === 403) return 'refused';
  return null;
}

/** 'marked' when the page's JSON-LD marks the article as not free to read. */
export function paywallFromHtml(html: string | null): PaywallSignal | null {
  if (!html) return null;
  const scripts = html.matchAll(
    /<script\b[^>]*\btype\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi
  );
  for (const [, body] of scripts) {
    let data: unknown;
    try {
      data = JSON.parse(body.trim());
    } catch {
      continue;
    }
    if (marksNotFree(data, 0)) return 'marked';
  }
  return null;
}

/** Looks through the JSON-LD items (arrays, @graph) for an article not free to read. */
function marksNotFree(node: unknown, depth: number): boolean {
  if (depth > 4 || typeof node !== 'object' || node === null) return false;
  if (Array.isArray(node)) return node.some((item) => marksNotFree(item, depth + 1));
  const item = node as Record<string, unknown>;
  if (Array.isArray(item['@graph']) && marksNotFree(item['@graph'], depth + 1)) return true;
  const value = item.isAccessibleForFree;
  return value === false || (typeof value === 'string' && value.trim().toLowerCase() === 'false');
}
