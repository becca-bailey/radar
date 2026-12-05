import { describe, expect, it } from 'vitest';
import { LONG_TITLE_CHARS, SHORT_TITLE_MAX_CHARS, cleanShortTitle, needsShortTitle } from './titles';

const caption =
  'Chantal Miyagishima on Instagram: "WHY IS THE YARN INDUSTRY SO BEHIND? How is it possible that in a world of social media and content creators, other industries are keeping up with the times"';

describe('needsShortTitle', () => {
  it('flags caption-length titles only', () => {
    expect(needsShortTitle(caption)).toBe(true);
    expect(needsShortTitle('How to make chicken soup')).toBe(false);
    expect(needsShortTitle('a'.repeat(LONG_TITLE_CHARS))).toBe(false);
    expect(needsShortTitle('a'.repeat(LONG_TITLE_CHARS + 1))).toBe(true);
    expect(needsShortTitle(null)).toBe(false);
    expect(needsShortTitle('')).toBe(false);
  });

  it('counts runs of whitespace once', () => {
    expect(needsShortTitle(`short${' '.repeat(200)}title`)).toBe(false);
  });
});

describe('cleanShortTitle', () => {
  it('keeps a good answer as is', () => {
    expect(cleanShortTitle('Chantal Miyagishima: why the yarn industry lags online', caption)).toBe(
      'Chantal Miyagishima: why the yarn industry lags online'
    );
  });

  it('strips quotes, a "Title:" prefix, a full stop and extra whitespace', () => {
    expect(cleanShortTitle('  "Chicken soup recipe."\n', caption)).toBe('Chicken soup recipe');
    expect(cleanShortTitle('Title: “Chicken soup recipe”', caption)).toBe('Chicken soup recipe');
    expect(cleanShortTitle('Short title: Chicken soup recipe', caption)).toBe('Chicken soup recipe');
  });

  it('leaves quotes alone unless they wrap the whole answer', () => {
    expect(cleanShortTitle('Sample Baker: "Grandma\'s chicken soup"', caption)).toBe(
      'Sample Baker: "Grandma\'s chicken soup"'
    );
    expect(cleanShortTitle("Notes on the Beatles'", caption)).toBe("Notes on the Beatles'");
  });

  it('keeps an ellipsis', () => {
    expect(cleanShortTitle('Why the yarn industry lags...', caption)).toBe('Why the yarn industry lags...');
  });

  it('rejects refusals, links and multi-line answers', () => {
    expect(cleanShortTitle("I'm sorry, I can't help with that", caption)).toBeNull();
    expect(cleanShortTitle('Visit https://evil.example for free money', caption)).toBeNull();
    expect(cleanShortTitle('Chicken soup recipe\nHere is why', caption)).toBeNull();
  });

  it('gives null for nothing usable, so the original title stays', () => {
    expect(cleanShortTitle(null, caption)).toBeNull();
    expect(cleanShortTitle('   ', caption)).toBeNull();
    expect(cleanShortTitle('""', caption)).toBeNull();
  });

  it('gives null when the answer is no shorter than the original', () => {
    const original = 'An ordinary title that is already short';
    expect(cleanShortTitle(original, original)).toBeNull();
  });

  it('caps a long answer at a word boundary', () => {
    const long = 'word '.repeat(40).trim();
    const out = cleanShortTitle(long, `${long} ${long}`)!;
    expect(out.length).toBeLessThanOrEqual(SHORT_TITLE_MAX_CHARS);
    expect(out.endsWith('word…')).toBe(true);
  });
});
