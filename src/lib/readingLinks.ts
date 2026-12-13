import { aggregatorName } from './aggregators';
import { archiveCheckFromMetadata } from './archiveSnapshots';

/**
 * Other ways to read an article (RAD-89): the publisher's page, the same
 * article in a news aggregator someone saved it from (RAD-88), and archive
 * snapshots ingest found. Radar finds all of these itself. Nobody adds
 * them by hand. The menu that shows them is RAD-91; gift links are RAD-90.
 */
export type ReadingLinkKind = 'original' | 'aggregator' | 'archive-today' | 'wayback';

export interface ReadingLink {
  kind: ReadingLinkKind;
  /** What to call it: "Original", "Apple News", "archive.today", "Wayback Machine". */
  label: string;
  url: string;
  /** When an archive snapshot was taken (ISO time). */
  capturedAt?: string;
}

/** A save, as the URLs it was shared as. */
export interface ReadingLinkSave {
  urls: string[];
}

/**
 * The URLs a save was shared as. RAD-93 adds `saves.other_urls` (the URLs a
 * merged duplicate was shared as); add them here when it lands.
 */
export function saveUrls(save: { original_url: string }): string[] {
  return [save.original_url];
}

/**
 * The ways to read a Link, the publisher's own page first. RAD-91 shows a
 * menu only when there's more than one.
 *
 * `link.metadata` is the Link's `metadata` column; archive links appear only
 * when ingest found a snapshot there. `saves` can be all saves of the Link
 * or just the reader's own: aggregator links come from them.
 */
export function readingLinks(
  link: { canonical_url: string; metadata?: unknown },
  saves: ReadingLinkSave[]
): ReadingLink[] {
  const links: ReadingLink[] = [{ kind: 'original', label: 'Original', url: link.canonical_url }];

  // One link per aggregator, from the first save that has one.
  const aggregators = new Set<string>();
  for (const save of saves) {
    for (const url of save.urls) {
      const name = aggregatorName(url);
      if (!name || aggregators.has(name) || url === link.canonical_url) continue;
      aggregators.add(name);
      links.push({ kind: 'aggregator', label: name, url });
    }
  }

  const archives = archiveCheckFromMetadata(link.metadata);
  if (archives?.archiveToday.state === 'found') {
    const { url, capturedAt } = archives.archiveToday;
    links.push({ kind: 'archive-today', label: 'archive.today', url, capturedAt });
  }
  if (archives?.wayback.state === 'found') {
    const { url, capturedAt } = archives.wayback;
    links.push({ kind: 'wayback', label: 'Wayback Machine', url, capturedAt });
  }

  return links;
}

/**
 * Whether Radar looks for other ways to read (READING_LINKS=true). Off
 * unless set, so it stays off in production until RAD-91's menu lands.
 */
export function readingLinksEnabled(): boolean {
  return import.meta.env.READING_LINKS === 'true';
}
