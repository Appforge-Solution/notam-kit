import { allDigits, collapseSpaces, digitsValue, upperAligned } from "./text.js";

export interface NotamTime {
  /** ISO-8601 UTC timestamp, or null for PERM/UFN/WIE/unparseable values. */
  iso: string | null;
  estimated: boolean;
  permanent: boolean;
  /** `UFN` - until further notice. */
  untilFurtherNotice: boolean;
  /** `WIE` - with immediate effect. */
  immediate: boolean;
  valid: boolean;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Builds an ISO timestamp from validated UTC components; accepts 2400 as end of day. */
export function utcIso(year: number, month: number, day: number, hour: number, minute: number): string | null {
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  if (minute < 0 || minute > 59) return null;
  if (hour < 0 || hour > 24 || (hour === 24 && minute !== 0)) return null;
  return new Date(Date.UTC(year, month - 1, day, hour, minute)).toISOString();
}

/** Parses `YYMMDDHHMM` (10 digits) or `YYYYMMDDHHMM` (12 digits) to ISO-8601 UTC. */
export function parseDateTimeGroup(s: string): string | null {
  if (!allDigits(s)) return null;
  if (s.length === 10) {
    return utcIso(2000 + digitsValue(s, 0, 2), digitsValue(s, 2, 4), digitsValue(s, 4, 6), digitsValue(s, 6, 8), digitsValue(s, 8, 10));
  }
  if (s.length === 12) {
    return utcIso(digitsValue(s, 0, 4), digitsValue(s, 4, 6), digitsValue(s, 6, 8), digitsValue(s, 8, 10), digitsValue(s, 10, 12));
  }
  return null;
}

/**
 * Strict ISO-8601 parser: `YYYY-MM-DD`, optionally followed by `T` (or a
 * space) and `HH:MM[:SS[.fff]]`, optionally followed by `Z`, `±HH:MM` or
 * `±HHMM`. Values without a zone designator are UTC (never host local time).
 * Calendar dates are validated (`2026-02-30` is rejected, not normalized).
 */
function parseIsoLike(s: string): string | null {
  if (s.length < 10 || s.length > 40) return null;
  if (!allDigits(s, 0, 4) || s.charAt(4) !== "-" || !allDigits(s, 5, 7) || s.charAt(7) !== "-" || !allDigits(s, 8, 10)) return null;
  const year = digitsValue(s, 0, 4);
  const month = digitsValue(s, 5, 7);
  const day = digitsValue(s, 8, 10);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  let i = 10;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let ms = 0;
  if (i < s.length && (s.charAt(i) === "T" || s.charAt(i) === " ")) {
    i++;
    if (!allDigits(s, i, i + 2) || s.charAt(i + 2) !== ":" || !allDigits(s, i + 3, i + 5)) return null;
    hour = digitsValue(s, i, i + 2);
    minute = digitsValue(s, i + 3, i + 5);
    i += 5;
    if (s.charAt(i) === ":") {
      if (!allDigits(s, i + 1, i + 3)) return null;
      second = digitsValue(s, i + 1, i + 3);
      i += 3;
      if (s.charAt(i) === "." || s.charAt(i) === ",") {
        const st = i + 1;
        let j = st;
        while (j < s.length && j - st < 9 && s.charCodeAt(j) >= 48 && s.charCodeAt(j) <= 57) j++;
        if (j === st) return null;
        ms = Math.floor(Number(`0.${s.slice(st, j)}`) * 1000);
        i = j;
      }
    }
    if (minute > 59 || second > 59 || hour > 24 || (hour === 24 && (minute !== 0 || second !== 0 || ms !== 0))) return null;
  }
  let offsetMinutes = 0;
  if (i < s.length) {
    const z = s.charAt(i);
    if (z === "Z" && i + 1 === s.length) {
      i++;
    } else if (z === "+" || z === "-") {
      const rest = s.slice(i + 1);
      let oh: number;
      let om: number;
      if (rest.length === 5 && rest.charAt(2) === ":" && allDigits(rest, 0, 2) && allDigits(rest, 3, 5)) {
        oh = digitsValue(rest, 0, 2);
        om = digitsValue(rest, 3, 5);
      } else if (rest.length === 4 && allDigits(rest)) {
        oh = digitsValue(rest, 0, 2);
        om = digitsValue(rest, 2, 4);
      } else if (rest.length === 2 && allDigits(rest)) {
        oh = digitsValue(rest);
        om = 0;
      } else {
        return null;
      }
      if (oh > 23 || om > 59) return null;
      offsetMinutes = (z === "-" ? -1 : 1) * (oh * 60 + om);
      i = s.length;
    } else {
      return null;
    }
  }
  if (i !== s.length) return null;
  const t = Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMinutes * 60_000;
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/**
 * Strict ISO-8601 → canonical UTC ISO string, or null. Impossible calendar
 * dates (`2026-02-30`) are rejected and values without a zone designator are
 * UTC (never host local time). Use this instead of `new Date(str)`.
 */
export function parseIsoUtc(s: string): string | null {
  return parseIsoLike(s);
}

/**
 * Parses a NOTAM item B)/C) value: `2612010600`, `2612151800 EST`,
 * `2612151800EST`, `PERM`, `UFN`, `WIE`, 12-digit groups or ISO-8601.
 */
export function parseNotamTime(input: string): NotamTime {
  let s = collapseSpaces(upperAligned(input));
  const result: NotamTime = {
    iso: null,
    estimated: false,
    permanent: false,
    untilFurtherNotice: false,
    immediate: false,
    valid: false,
  };
  if (s === "PERM") return { ...result, permanent: true, valid: true };
  if (s === "UFN") return { ...result, untilFurtherNotice: true, valid: true };
  if (s === "WIE") return { ...result, immediate: true, valid: true };
  if (s.endsWith("EST")) {
    result.estimated = true;
    s = s.slice(0, -3).trim();
  }
  const iso = parseDateTimeGroup(s) ?? parseIsoLike(s);
  if (iso !== null) {
    result.iso = iso;
    result.valid = true;
  }
  return result;
}

export function toEpoch(iso: string | null): number | null {
  if (iso === null) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}
