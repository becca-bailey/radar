import { describe, expect, it } from 'vitest';
import { backfillShortTitles, leadFor, planShortTitle, type LongTitleLink, type ShortTitleUpdate } from './shortTitleBackfill';
import { withOriginalTitle } from './titles';

const caption =
  'Chantal Miyagishima on Instagram: "WHY IS THE YARN INDUSTRY SO BEHIND? How is it possible that in a world of social media and content creators"';

function link(over: Partial<LongTitleLink> = {}): LongTitleLink {
  return {
    id: 'a',
    title: caption,
    lead_text: 'Yarn shops and social media',
    full_text: 'Body of the post.',
    metadata: { image: 'https://example.com/i.jpg' },
    ...over,
  };
}

async function* pages(...p: LongTitleLink[][]) {
  for (const page of p) yield page;
}

describe('leadFor', () => {
  it('uses the stored lead, else the opening of the archived text', () => {
    expect(leadFor({ lead_text: 'Lead', full_text: 'Text' })).toBe('Lead');
    expect(leadFor({ lead_text: null, full_text: 'x'.repeat(500) })).toBe('x'.repeat(400));
    expect(leadFor({ lead_text: null, full_text: null })).toBe('');
  });
});

describe('withOriginalTitle', () => {
  it('puts the title on top unless the text already has it', () => {
    expect(withOriginalTitle('Body', 'Title')).toBe('Title\n\nBody');
    expect(withOriginalTitle('Intro. Title. Body', 'Title')).toBe('Intro. Title. Body');
    expect(withOriginalTitle(null, 'Title')).toBe('Title');
  });
});

describe('planShortTitle', () => {
  it('sets the short title and keeps the old one and the other metadata', () => {
    expect(planShortTitle(link(), 'Chantal Miyagishima: Yarn industry and social media')).toEqual({
      id: 'a',
      title: 'Chantal Miyagishima: Yarn industry and social media',
      full_text: `${caption}\n\nBody of the post.`,
      metadata: { image: 'https://example.com/i.jpg', originalTitle: caption },
    });
  });

  it('copes with a link that has no metadata or text', () => {
    const plan = planShortTitle(link({ metadata: null, full_text: null }), 'Yarn industry');
    expect(plan?.metadata).toEqual({ originalTitle: caption });
    expect(plan?.full_text).toBe(caption);
  });

  it('leaves links alone when the model has nothing usable', () => {
    expect(planShortTitle(link(), null)).toBeNull();
    expect(planShortTitle(link(), "I'm sorry, I can't help with that")).toBeNull();
    expect(planShortTitle(link(), 'line one\nline two')).toBeNull();
  });

  it('never touches a link twice, or one with a short title', () => {
    expect(planShortTitle(link({ metadata: { originalTitle: caption } }), 'Yarn')).toBeNull();
    expect(planShortTitle(link({ title: 'Already short' }), 'Short')).toBeNull();
  });
});

describe('backfillShortTitles', () => {
  it('updates, skips and counts', async () => {
    const saved: ShortTitleUpdate[] = [];
    const counts = await backfillShortTitles({
      links: () =>
        pages(
          [link({ id: 'a' }), link({ id: 'b', title: `${caption} (refused)` })],
          [link({ id: 'c', metadata: { originalTitle: 'x' } }), link({ id: 'd', title: 'Short title' })]
        ),
      shortTitle: async (title) => (title.endsWith('(refused)') ? null : 'Yarn industry'),
      save: async (update) => {
        saved.push(update);
        return true;
      },
    });
    expect(counts).toEqual({ updated: 1, skipped: 1, changed: 0, failed: 0 });
    expect(saved.map((s) => s.id)).toEqual(['a']);
  });

  it('asks the model about done links never, and writes nothing in a dry run', async () => {
    const asked: string[] = [];
    const counts = await backfillShortTitles({
      links: () => pages([link({ id: 'a' }), link({ id: 'c', metadata: { originalTitle: 'x' } })]),
      shortTitle: async (title) => {
        asked.push(title);
        return 'Yarn industry';
      },
      save: async () => {
        throw new Error('should not write');
      },
      dryRun: true,
    });
    expect(asked).toHaveLength(1);
    expect(counts.updated).toBe(1);
  });

  it('counts links that changed underneath it, and failed writes', async () => {
    const counts = await backfillShortTitles({
      links: () => pages([link({ id: 'a' }), link({ id: 'b' })]),
      shortTitle: async () => 'Yarn industry',
      save: async (update) => {
        if (update.id === 'b') throw new Error('boom');
        return false;
      },
    });
    expect(counts).toEqual({ updated: 0, skipped: 0, changed: 1, failed: 1 });
  });

  it('keeps no more model calls in flight than asked', async () => {
    let inFlight = 0;
    let peak = 0;
    await backfillShortTitles({
      links: () => pages(Array.from({ length: 10 }, (_, i) => link({ id: String(i) }))),
      shortTitle: async () => {
        peak = Math.max(peak, ++inFlight);
        await new Promise((r) => setTimeout(r, 1));
        inFlight--;
        return 'Yarn industry';
      },
      save: async () => true,
      concurrency: 3,
    });
    expect(peak).toBe(3);
  });
});
