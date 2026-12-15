/**
 * Deterministic character-level scanning helpers. Nothing in this module (or
 * the parsers built on it) uses backtracking regular expressions, so every
 * scan is linear in the input length.
 */

export function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

export function isUpperAlpha(c: number): boolean {
  return c >= 65 && c <= 90;
}

export function isAlpha(c: number): boolean {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

export function isAlnum(c: number): boolean {
  return isDigit(c) || isAlpha(c);
}

export function isSpace(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 11 || c === 12 || c === 160;
}

/**
 * Upper-cases a string while guaranteeing that indices stay aligned with the
 * original (only ASCII letters are folded when a Unicode mapping would change
 * the length).
 */
export function upperAligned(s: string): string {
  const up = s.toUpperCase();
  if (up.length === s.length) return up;
  const parts: string[] = [];
  const CHUNK = 4096;
  for (let start = 0; start < s.length; start += CHUNK) {
    const end = Math.min(s.length, start + CHUNK);
    const codes: number[] = new Array<number>(end - start);
    for (let i = start; i < end; i++) {
      const c = s.charCodeAt(i);
      codes[i - start] = c >= 97 && c <= 122 ? c - 32 : c;
    }
    parts.push(String.fromCharCode(...codes));
  }
  return parts.join("");
}

export interface Token {
  text: string;
  start: number;
  end: number;
}

/** Splits on whitespace, keeping offsets. Linear time. */
export function tokenize(s: string, from = 0, to = s.length): Token[] {
  const out: Token[] = [];
  let i = from;
  while (i < to) {
    while (i < to && isSpace(s.charCodeAt(i))) i++;
    if (i >= to) break;
    const start = i;
    while (i < to && !isSpace(s.charCodeAt(i))) i++;
    out.push({ text: s.slice(start, i), start, end: i });
  }
  return out;
}

/** Collapses every whitespace run to a single space and trims. */
export function collapseSpaces(s: string): string {
  let out = "";
  let pendingSpace = false;
  let chunkStart = -1;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (isSpace(c)) {
      if (chunkStart >= 0) {
        out += s.slice(chunkStart, i);
        chunkStart = -1;
      }
      pendingSpace = out.length > 0;
    } else {
      if (chunkStart < 0) {
        if (pendingSpace) out += " ";
        pendingSpace = false;
        chunkStart = i;
      }
    }
  }
  if (chunkStart >= 0) out += s.slice(chunkStart);
  return out;
}

export function allDigits(s: string, from = 0, to = s.length): boolean {
  if (to <= from) return false;
  for (let i = from; i < to; i++) if (!isDigit(s.charCodeAt(i))) return false;
  return true;
}

export function allUpperAlpha(s: string): boolean {
  if (s.length === 0) return false;
  for (let i = 0; i < s.length; i++) if (!isUpperAlpha(s.charCodeAt(i))) return false;
  return true;
}

export function allAlnum(s: string): boolean {
  if (s.length === 0) return false;
  for (let i = 0; i < s.length; i++) if (!isAlnum(s.charCodeAt(i))) return false;
  return true;
}

/** Parses an unsigned decimal integer from a digit-only slice. */
export function digitsValue(s: string, from = 0, to = s.length): number {
  let v = 0;
  for (let i = from; i < to; i++) v = v * 10 + (s.charCodeAt(i) - 48);
  return v;
}

/** Parses an unsigned decimal number such as `12`, `2.5` or `.5`. Returns null if malformed. */
export function parseUnsignedDecimal(s: string): number | null {
  if (s.length === 0 || s.length > 32) return null;
  let seenDot = false;
  let digits = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 46) {
      if (seenDot) return null;
      seenDot = true;
    } else if (isDigit(c)) {
      digits++;
    } else {
      return null;
    }
  }
  if (digits === 0) return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

export function boundaryBefore(s: string, i: number): boolean {
  return i === 0 || !isAlnum(s.charCodeAt(i - 1));
}

export function boundaryAfter(s: string, i: number): boolean {
  return i >= s.length || !isAlnum(s.charCodeAt(i));
}

/** Finds `word` at a word boundary starting the search at `from`. Linear in input length. */
export function indexOfWord(s: string, word: string, from = 0, to = s.length): number {
  let i = s.indexOf(word, from);
  while (i >= 0 && i + word.length <= to) {
    if (boundaryBefore(s, i) && boundaryAfter(s, i + word.length)) return i;
    i = s.indexOf(word, i + 1);
  }
  return -1;
}
