/**
 * Text that looks empty but is not. JavaScript's trim() removes ordinary spaces and the no-break space, but not zero-width characters, the Hangul
 * filler, the Braille blank and similar characters that show as nothing. Typing only those into a "required" box used to count as an answer.
 * `cleanText` removes all of them from both ends of a text, so "required" and "at least N characters" are judged on what a person can actually see.
 */
// Control, format (zero-width space/joiner, soft hyphen, bidi marks, BOM), line/paragraph separators and every space separator (Zs, including U+0020, U+00A0, U+3000),
// plus the blank-looking characters that are not in those categories: Hangul fillers (U+115F, U+1160, U+3164, U+FFA0), Braille blank (U+2800),
// combining grapheme joiner (U+034F), Khmer inherent vowels (U+17B4, U+17B5) and the Mongolian free variation selectors.
const BLANK = String.raw`[\p{Cc}\p{Cf}\p{Zs}\p{Zl}\p{Zp}\u115F\u1160\u3164\uFFA0\u2800\u034F\u17B4\u17B5\u180B-\u180F]`;
const ENDS = new RegExp(`^${BLANK}+|${BLANK}+$`, 'gu');
const ALL_BLANK = new RegExp(`^${BLANK}*$`, 'u');

/** The text without blank-looking characters at the start and end. A text made only of them becomes ''. */
export const cleanText = (s: string): string => s.replace(ENDS, '');

/** A day written 2026-11-20 that is on the calendar. JavaScript reads 2026-02-30 as March 2, so the day must also come back unchanged. */
export const isRealDay = (s: string): boolean => {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : null;
  return !!d && !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
};

/** True when nothing a person could read is there. */
export const isBlank = (s: string | null | undefined): boolean => ALL_BLANK.test(s ?? '');

/** Half of an emoji (or another character that takes two units) on its own: the database cannot store it. */
const LONE_HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** The text with any stray half character replaced by the "unknown character" sign. */
export const wellFormed = (s: string): string => s.replace(LONE_HALF, '\uFFFD');

/** The first `max` units of a text, never splitting an emoji in two: when the cut would fall inside one, it is left out whole. */
export function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  const last = s.charCodeAt(max - 1);
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** True when lists and objects sit inside each other more than `max` deep. A loop, so it cannot run out of room itself. */
export function tooDeep(value: unknown, max: number): boolean {
  const waiting: [unknown, number][] = [[value, 1]];
  while (waiting.length) {
    const [v, depth] = waiting.pop()!;
    if (!v || typeof v !== 'object') continue;
    if (depth > max) return true;
    for (const child of Object.values(v)) waiting.push([child, depth + 1]);
  }
  return false;
}

/** Cleans every text inside a value that came from a request (objects, lists), leaving numbers, booleans and the named keys (such as passwords) alone. */
export function cleanDeep<T>(value: T, skipKeys: readonly string[] = []): T {
  if (typeof value === 'string') return cleanText(wellFormed(value)) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => cleanDeep(v, skipKeys)) as unknown as T;
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = skipKeys.includes(k) ? v : cleanDeep(v, skipKeys);
    return out as T;
  }
  return value;
}
