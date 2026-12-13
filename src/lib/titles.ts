/**
 * Long titles (RAD-85). Social posts often have no real title, so the page
 * title is the whole caption: "Name on Instagram: "…three paragraphs…"".
 * Cutting that off would only show the opening line, which rarely says what
 * the post is about. So at ingest a long title is rewritten into a short one
 * that does (see shortTitleWithLlm), and cards clamp whatever is left.
 */

/** Titles longer than this get a short title written for them at ingest. */
export const LONG_TITLE_CHARS = 90;

/** Short titles are capped at this, whatever the model sends back. */
export const SHORT_TITLE_MAX_CHARS = 80;

/** Archived text (links.full_text) is capped at this. */
export const MAX_TEXT_CHARS = 400_000;

export function needsShortTitle(title: string | null | undefined): boolean {
  return !!title && title.replace(/\s+/g, ' ').trim().length > LONG_TITLE_CHARS;
}

const QUOTE_PAIRS: Record<string, string> = { '"': '"', "'": "'", '“': '”', '‘': '’', '«': '»' };

/** Answers that aren't a title: refusals, apologies, links. */
const NOT_A_TITLE = /^(i'?m sorry|sorry|i can(no|')t|i am unable|as an ai)\b|https?:\/\/|www\./i;

/**
 * Tidy what the model sent back: no "Title:" label, wrapping quotes or
 * trailing full stop. Null when there's nothing usable (a refusal, a link,
 * more than one line), or it isn't shorter than the original, so the
 * caller keeps the original title.
 */
export function cleanShortTitle(raw: string | null | undefined, original: string): string | null {
  if (!raw) return null;
  let s = raw.trim();
  if (/\n/.test(s)) return null;
  s = s.replace(/\s+/g, ' ').replace(/^(short\s+)?title:\s*/i, '');
  const close = QUOTE_PAIRS[s[0]];
  if (close && s.length > 1 && s.endsWith(close)) s = s.slice(1, -1).trim();
  if (/[^.]\.$/.test(s)) s = s.slice(0, -1).trim();
  if (!s || NOT_A_TITLE.test(s)) return null;
  if (s.length > SHORT_TITLE_MAX_CHARS) {
    const cut = s.slice(0, SHORT_TITLE_MAX_CHARS - 1);
    const lastSpace = cut.lastIndexOf(' ');
    s = `${(lastSpace > 40 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:–—-]+$/, '')}…`;
  }
  return s.length < original.trim().length ? s : null;
}

/**
 * Archived text with the page's own title at the top, unless it's already in
 * there, so keyword search, export and the reader view keep the caption once
 * a short title replaces it.
 */
export function withOriginalTitle(fullText: string | null | undefined, originalTitle: string): string {
  const text = fullText ?? '';
  if (text.includes(originalTitle)) return text;
  return `${originalTitle}\n\n${text}`.trim().slice(0, MAX_TEXT_CHARS);
}
