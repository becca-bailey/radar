import { describe, expect, it } from 'vitest';
import { canonicalUrlFor, normalizeUrl } from './canonicalize';
import { GIFT_LINK_PATTERNS, giftLinkPublisher, isGiftLink, withoutGiftParams } from './giftLinks';

/**
 * One real gift link per publisher, as people shared them on Hacker News and
 * Bluesky (found 2026-12-13). Article paths and param names are as shared;
 * the token values are replaced with placeholders of the same shape, since a
 * real token can identify the subscriber who made it.
 */
const CASES: Array<{ publisher: string; gift: string; plain: string }> = [
  {
    publisher: 'The New York Times',
    gift: 'https://www.nytimes.com/2025/09/05/technology/anthropic-settlement-copyright-ai.html?unlocked_article_code=1.aaa.BbBb.CcCcCcCcCcCc&smid=url-share',
    plain: 'https://www.nytimes.com/2025/09/05/technology/anthropic-settlement-copyright-ai.html',
  },
  {
    publisher: 'The New York Times',
    gift: 'https://www.nytimes.com/athletic/7678881/2026/10/10/georgia-alabama-pass-interference-kalen-deboer/?unlocked_article_code=1.aaa.BbBb.CcCcCcCcCcCc&source=athletic_user_shared_gift_article_copylink&smid=url-share-ta',
    plain: 'https://www.nytimes.com/athletic/7678881/2026/10/10/georgia-alabama-pass-interference-kalen-deboer/',
  },
  {
    publisher: 'The Washington Post',
    gift: 'https://www.washingtonpost.com/style/2026/12/13/trumps-name-came-down-kennedy-centers-tarp-endures/?pwapi_token=eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJyZWFzb24iOiJnaWZ0In0.placeholder-signature',
    plain: 'https://www.washingtonpost.com/style/2026/12/13/trumps-name-came-down-kennedy-centers-tarp-endures/',
  },
  {
    publisher: 'The Atlantic',
    gift: 'https://www.theatlantic.com/ideas/2026/04/trump-iran-war-speech/686663/?gift=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-AbCd&utm_source=copy-link&utm_medium=social&utm_campaign=share',
    plain: 'https://www.theatlantic.com/ideas/2026/04/trump-iran-war-speech/686663/',
  },
  {
    publisher: 'The Wall Street Journal',
    gift: 'https://www.wsj.com/tech/steve-jobs-apple-next-cia-161b65f9?st=AbCdEf&reflink=desktopwebshare_permalink',
    plain: 'https://www.wsj.com/tech/steve-jobs-apple-next-cia-161b65f9',
  },
  {
    publisher: 'The Wall Street Journal',
    gift: 'https://www.wsj.com/opinion/donald-trump-save-america-act-elections-voting-7cc3fe5b?st=AbCdEf',
    plain: 'https://www.wsj.com/opinion/donald-trump-save-america-act-elections-voting-7cc3fe5b',
  },
  {
    publisher: 'Bloomberg',
    gift: 'https://www.bloomberg.com/news/features/2024-05-29/starbucks-wait-times-jump-after-changing-work-algorithm-staffers-say?accessToken=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzb3VyY2UiOiJTdWJzY3JpYmVyR2lmdGVkQXJ0aWNsZSJ9.placeholder-signature',
    plain: 'https://www.bloomberg.com/news/features/2024-05-29/starbucks-wait-times-jump-after-changing-work-algorithm-staffers-say',
  },
  {
    publisher: 'Financial Times',
    gift: 'https://www.ft.com/content/e377dfe0-8c31-11e8-affd-da9960227309?accessToken=zwAAAplaceholder.MEYCIQplaceholder&sharetype=gift&token=00000000-0000-4000-8000-000000000000',
    plain: 'https://www.ft.com/content/e377dfe0-8c31-11e8-affd-da9960227309',
  },
  {
    publisher: 'The Economist',
    gift: 'https://economist.com/leaders/2025/09/11/what-if-the-3trn-ai-investment-boom-goes-wrong?giftId=00000000-0000-4000-8000-000000000000&utm_campaign=gifted_article',
    plain: 'https://economist.com/leaders/2025/09/11/what-if-the-3trn-ai-investment-boom-goes-wrong',
  },
];

describe('gift links', () => {
  it('has a case for every publisher in the table', () => {
    const covered = new Set(CASES.map((c) => c.publisher));
    for (const p of GIFT_LINK_PATTERNS) expect(covered).toContain(p.publisher);
  });

  for (const { publisher, gift, plain } of CASES) {
    describe(publisher, () => {
      it('canonicalizes to the same URL as a plain share', () => {
        expect(normalizeUrl(gift)).toBe(normalizeUrl(plain));
        // Ingest's path, with no page to read a rel="canonical" from.
        expect(canonicalUrlFor(gift, null)).toBe(normalizeUrl(plain));
      });

      it('is recognized as a gift link, and the plain URL is not', () => {
        expect(giftLinkPublisher(gift)).toBe(publisher);
        expect(isGiftLink(gift)).toBe(true);
        expect(isGiftLink(plain)).toBe(false);
      });
    });
  }

  it('reads FT and Bloomberg param names in any case', () => {
    const ft = 'https://www.ft.com/content/abc?AccessToken=x&shareType=gift';
    expect(isGiftLink(ft)).toBe(true);
    expect(normalizeUrl(ft)).toBe('https://www.ft.com/content/abc');
  });

  it("doesn't call a plain FT share a gift", () => {
    const url = 'https://www.ft.com/content/6a77d81b-7376-4ccf-80a2-3336af04d04b?shareType=nongift';
    expect(isGiftLink(url)).toBe(false);
    expect(normalizeUrl(url)).toBe('https://www.ft.com/content/6a77d81b-7376-4ccf-80a2-3336af04d04b');
  });

  it("keeps FT's generic token param when there's no gift", () => {
    expect(normalizeUrl('https://www.ft.com/tool?token=abc')).toBe('https://www.ft.com/tool?token=abc');
  });

  it('matches subdomains', () => {
    expect(giftLinkPublisher('https://jp.wsj.com/articles/x-55de86d2?st=AbCdEf')).toBe('The Wall Street Journal');
  });

  it('leaves the same params alone on other sites', () => {
    expect(isGiftLink('https://example.com/a?gift=x')).toBe(false);
    expect(normalizeUrl('https://example.com/a?gift=x&st=y&accessToken=z')).toBe(
      'https://example.com/a?accessToken=z&gift=x&st=y'
    );
    expect(isGiftLink('https://notwsj.com/a?st=x')).toBe(false);
  });

  it('needs a value for the gift param', () => {
    expect(isGiftLink('https://www.theatlantic.com/a/1/?gift=')).toBe(false);
  });

  it('returns null for junk', () => {
    expect(giftLinkPublisher('not a url')).toBeNull();
    expect(isGiftLink('')).toBe(false);
  });
});

describe('withoutGiftParams', () => {
  it('drops only the gift params, keeping the rest of the URL as it was', () => {
    expect(withoutGiftParams('https://www.wsj.com/a-1?mod=x&st=AbCdEf&reflink=share#top')).toBe(
      'https://www.wsj.com/a-1?mod=x#top'
    );
  });

  it("doesn't re-encode the params it keeps", () => {
    expect(withoutGiftParams('https://www.wsj.com/a?q=a%20b&st=X&p=c%2Fd')).toBe('https://www.wsj.com/a?q=a%20b&p=c%2Fd');
    expect(withoutGiftParams('https://www.theatlantic.com/a/1/?gift=X')).toBe('https://www.theatlantic.com/a/1/');
  });

  it('returns other URLs untouched', () => {
    const url = 'https://example.com/a?gift=x&utm_source=y';
    expect(withoutGiftParams(url)).toBe(url);
    expect(withoutGiftParams('not a url')).toBe('not a url');
  });
});
