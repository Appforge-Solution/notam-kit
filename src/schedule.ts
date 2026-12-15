import { solarEventUtcMinutes } from "./sun.js";
import { collapseSpaces, digitsValue, isAlpha, isDigit, isSpace, upperAligned } from "./text.js";
import type { LatLon } from "./types.js";

/** A time of day in UTC: a clock time, or sunrise/sunset with an offset. */
export type TimeOfDay =
  | { kind: "clock"; minutes: number }
  | { kind: "sunrise" | "sunset"; offsetMinutes: number };

export interface TimeSpan {
  start: TimeOfDay;
  end: TimeOfDay;
}

/** A calendar day; `month` is null when the schedule names day numbers only. */
export interface MonthDay {
  month: number | null;
  day: number;
}

export interface DateRange {
  from: MonthDay;
  to: MonthDay;
}

export interface RecurringClause {
  kind: "recurring";
  /** 0 = Sunday ... 6 = Saturday. Empty = every weekday. */
  weekdays: number[];
  excludedWeekdays: number[];
  /** Empty = every date. */
  dates: DateRange[];
  excludedDates: DateRange[];
  /** Empty = the whole day (H24). */
  spans: TimeSpan[];
  /** `include` when the clause applies only on public holidays (not evaluable). */
  holidays: "include" | "exclude" | null;
}

export interface ContinuousClause {
  kind: "continuous";
  from: MonthDay & { minutes: number };
  to: MonthDay & { minutes: number };
}

export type ScheduleClause = RecurringClause | ContinuousClause;

export interface Schedule {
  raw: string;
  clauses: ScheduleClause[];
  /** Any span uses SR/SS. Evaluation then needs a location. */
  solar: boolean;
  /** Mentions public holidays (`HOL`), which cannot be resolved offline. */
  holidayDependent: boolean;
  /** Tokens that were not understood. Evaluation returns `unknown` instead of `inactive` when present. */
  unparsed: string[];
}

export type Activity = "active" | "inactive" | "unknown";

const WEEKDAYS: Readonly<Record<string, number>> = { SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6 };
const MONTHS: Readonly<Record<string, number>> = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
};
const NOISE_WORDS = new Set(["AND", "DAILY", "DLY", "EVERY", "DAY", "DAYS", "ONLY", "UTC", "Z", "TIL", "FM", "FROM", "BTN", "BETWEEN"]);

type TokType = "word" | "num" | "dash" | "sep" | "other";
interface Tok {
  type: TokType;
  text: string;
}
// Phantom brands: let the guards below narrow without excluding `Tok` in the false branch.
type WordTok = Tok & { readonly kind: "word" };
type NumTok = Tok & { readonly kind: "num" };

function lex(s: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s.charCodeAt(i);
    if (isSpace(c)) {
      i++;
    } else if (isAlpha(c)) {
      const st = i;
      while (i < s.length && isAlpha(s.charCodeAt(i))) i++;
      out.push({ type: "word", text: s.slice(st, i) });
    } else if (isDigit(c)) {
      const st = i;
      while (i < s.length && isDigit(s.charCodeAt(i))) i++;
      out.push({ type: "num", text: s.slice(st, i) });
    } else if (c === 45 || c === 0x2013) {
      out.push({ type: "dash", text: "-" });
      i++;
    } else if (c === 44 || c === 59 || c === 46) {
      out.push({ type: "sep", text: s.charAt(i) });
      i++;
    } else {
      // Runs of unexpected characters collapse into a single token.
      const st = i;
      i++;
      while (i < s.length) {
        const d = s.charCodeAt(i);
        if (isSpace(d) || isAlpha(d) || isDigit(d) || d === 45 || d === 0x2013 || d === 44 || d === 59 || d === 46) break;
        i++;
      }
      out.push({ type: "other", text: s.slice(st, Math.min(i, st + 16)) });
    }
  }
  return out;
}

const MAX_UNPARSED = 32;

function emptyClause(): RecurringClause {
  return { kind: "recurring", weekdays: [], excludedWeekdays: [], dates: [], excludedDates: [], spans: [], holidays: null };
}

function clauseIsEmpty(c: RecurringClause): boolean {
  return c.weekdays.length === 0 && c.excludedWeekdays.length === 0 && c.dates.length === 0 && c.excludedDates.length === 0 && c.spans.length === 0 && c.holidays === null;
}

function clockMinutes(text: string): number | null {
  if (text.length !== 4) return null;
  const h = digitsValue(text, 0, 2);
  const m = digitsValue(text, 2, 4);
  if (h > 24 || m > 59 || (h === 24 && m !== 0)) return null;
  return h * 60 + m;
}

/**
 * Parses an item D) schedule, e.g. `MON-FRI 0700-1600`, `0600-1800`,
 * `H24`, `SR-SS`, `SR MINUS30-SS PLUS30`, `MAY 01-15 0800-1200`,
 * `MAR 01 03 05 0700-1300, MAR 10-12 0600-1000`, `DEC 30 2200-JAN 02 0600`
 * or `MON-FRI EXC HOL 0700-1600`. Recursive descent over a token list:
 * every token is consumed once, so parsing is linear.
 */
export function parseSchedule(input: string): Schedule {
  const raw = collapseSpaces(input);
  const toks = lex(upperAligned(raw));
  const schedule: Schedule = { raw, clauses: [], solar: false, holidayDependent: false, unparsed: [] };
  let p = 0;
  let cur = emptyClause();
  let exclude = false;

  const flush = (): void => {
    if (!clauseIsEmpty(cur)) schedule.clauses.push(cur);
    cur = emptyClause();
    exclude = false;
  };
  const peek = (k = 0): Tok | undefined => toks[p + k];
  const pushUnparsed = (text: string): void => {
    if (schedule.unparsed.length < MAX_UNPARSED) schedule.unparsed.push(text);
  };

  const isWeekday = (t: Tok | undefined): t is WordTok => t?.type === "word" && WEEKDAYS[t.text] !== undefined;
  const isMonth = (t: Tok | undefined): t is WordTok => t?.type === "word" && MONTHS[t.text] !== undefined;
  const isDay = (t: Tok | undefined): t is NumTok => t?.type === "num" && t.text.length <= 2 && Number(t.text) >= 1 && Number(t.text) <= 31;
  const isClock = (t: Tok | undefined): t is NumTok => t?.type === "num" && clockMinutes(t.text) !== null;
  const isSolar = (t: Tok | undefined): t is WordTok => t?.type === "word" && (t.text === "SR" || t.text === "SS");

  const parseTimePoint = (): TimeOfDay | null => {
    const t = peek();
    if (isClock(t)) {
      p++;
      return { kind: "clock", minutes: clockMinutes(t.text) ?? 0 };
    }
    if (isSolar(t)) {
      p++;
      schedule.solar = true;
      let offset = 0;
      const mod = peek();
      const amount = peek(1);
      if (mod?.type === "word" && (mod.text === "MINUS" || mod.text === "PLUS") && amount?.type === "num" && amount.text.length <= 3) {
        offset = (mod.text === "MINUS" ? -1 : 1) * Number(amount.text);
        p += 2;
      }
      return { kind: t.text === "SR" ? "sunrise" : "sunset", offsetMinutes: offset };
    }
    return null;
  };

  const parseSpan = (): boolean => {
    const save = p;
    const start = parseTimePoint();
    if (!start || peek()?.type !== "dash") {
      p = save;
      return false;
    }
    p++;
    const end = parseTimePoint();
    if (!end) {
      p = save;
      return false;
    }
    cur.spans.push({ start, end });
    // Exclusions listed before the span ("MON-FRI EXC HOL 0700-1600") end here.
    exclude = false;
    return true;
  };

  /** Parses a list of day numbers (with optional month switches) starting at a day or month token. */
  const parseDates = (initialMonth: number | null): void => {
    let month = initialMonth;
    for (;;) {
      const t = peek();
      if (isMonth(t)) {
        month = MONTHS[t.text] ?? null;
        p++;
        continue;
      }
      if (!isDay(t)) return;
      const d1 = Number(t.text);
      const fromMonth = month;
      p++;
      // Continuous range: <day> <time> - [<month>] <day> <time>
      if (isClock(peek()) && peek(1)?.type === "dash") {
        const save = p;
        const t1 = clockMinutes(peek()?.text ?? "") ?? 0;
        p += 2;
        let month2 = month;
        if (isMonth(peek())) {
          month2 = MONTHS[peek()?.text ?? ""] ?? null;
          p++;
        }
        const d2tok = peek();
        const t2tok = peek(1);
        if (isDay(d2tok) && isClock(t2tok)) {
          p += 2;
          flush();
          schedule.clauses.push({
            kind: "continuous",
            from: { month, day: d1, minutes: t1 },
            to: { month: month2, day: Number(d2tok.text), minutes: clockMinutes(t2tok.text) ?? 0 },
          });
          return;
        }
        p = save;
        (exclude ? cur.excludedDates : cur.dates).push({ from: { month, day: d1 }, to: { month, day: d1 } });
        return;
      }
      let to: MonthDay = { month, day: d1 };
      if (peek()?.type === "dash") {
        const n1 = peek(1);
        const n2 = peek(2);
        if (isDay(n1)) {
          to = { month, day: Number(n1.text) };
          p += 2;
        } else if (isMonth(n1) && isDay(n2)) {
          to = { month: MONTHS[n1.text] ?? null, day: Number(n2.text) };
          month = to.month;
          p += 3;
        }
      }
      (exclude ? cur.excludedDates : cur.dates).push({ from: { month: fromMonth, day: d1 }, to });
    }
  };

  while (p < toks.length) {
    const t = toks[p];
    if (t === undefined) break;
    if (t.type === "sep") {
      if (cur.spans.length > 0) flush();
      p++;
      continue;
    }
    if (isWeekday(t)) {
      // "DAILY 0700-1600 EXC SUN": a trailing exclusion belongs to the current clause.
      if (cur.spans.length > 0 && !exclude) flush();
      const from = WEEKDAYS[t.text] ?? 0;
      p++;
      let to = from;
      if (peek()?.type === "dash" && isWeekday(peek(1))) {
        to = WEEKDAYS[peek(1)?.text ?? ""] ?? from;
        p += 2;
      }
      const target = exclude ? cur.excludedWeekdays : cur.weekdays;
      for (let d = from, guard = 0; guard < 7; d = (d + 1) % 7, guard++) {
        if (!target.includes(d)) target.push(d);
        if (d === to) break;
      }
      continue;
    }
    if (isMonth(t)) {
      if (cur.spans.length > 0 && !exclude) flush();
      p++;
      // Range of whole months: "JUN-AUG".
      if (peek()?.type === "dash" && isMonth(peek(1))) {
        const m1 = MONTHS[t.text] ?? 1;
        const m2 = MONTHS[peek(1)?.text ?? ""] ?? m1;
        p += 2;
        (exclude ? cur.excludedDates : cur.dates).push({ from: { month: m1, day: 1 }, to: { month: m2, day: 31 } });
        continue;
      }
      if (!isDay(peek())) {
        const m = MONTHS[t.text] ?? 1;
        (exclude ? cur.excludedDates : cur.dates).push({ from: { month: m, day: 1 }, to: { month: m, day: 31 } });
        continue;
      }
      parseDates(MONTHS[t.text] ?? null);
      continue;
    }
    if (isDay(t) && !isClock(t)) {
      if (cur.spans.length > 0 && !exclude) flush();
      parseDates(null);
      continue;
    }
    if (isClock(t) || isSolar(t)) {
      if (!parseSpan()) {
        pushUnparsed(t.text);
        p++;
      }
      continue;
    }
    if (t.type === "word") {
      if (t.text === "H" && peek(1)?.type === "num" && peek(1)?.text === "24") {
        cur.spans.push({ start: { kind: "clock", minutes: 0 }, end: { kind: "clock", minutes: 1440 } });
        p += 2;
        continue;
      }
      if (t.text === "EXC" || t.text === "EXCEPT") {
        exclude = true;
        p++;
        continue;
      }
      if (t.text === "HOL" || t.text === "HOLIDAYS" || t.text === "PH") {
        schedule.holidayDependent = true;
        cur.holidays = exclude ? "exclude" : "include";
        p++;
        continue;
      }
      if (NOISE_WORDS.has(t.text)) {
        if ((t.text === "DAILY" || t.text === "DLY") && cur.spans.length > 0) flush();
        p++;
        continue;
      }
    }
    pushUnparsed(t.text);
    p++;
  }
  flush();
  return schedule;
}

/** A UTC calendar day handed to a holiday calendar. */
export interface CalendarDay {
  year: number;
  /** 1-12. */
  month: number;
  day: number;
}

/**
 * Public holiday calendar: ISO dates (`2026-12-25`) or a predicate. Without
 * one, `HOL` clauses evaluate to `unknown` on days they could apply to.
 */
export type HolidayCalendar = readonly string[] | ReadonlySet<string> | ((day: CalendarDay) => boolean);

export interface EvaluateOptions {
  /** Location used to resolve SR/SS (sunrise/sunset). */
  location?: LatLon | null;
  /** Public holidays used to decide `HOL` / `EXC HOL` clauses. */
  holidays?: HolidayCalendar | null;
}

interface DayParts {
  year: number;
  month: number;
  day: number;
  weekday: number;
}

function dayParts(t: number): DayParts {
  const d = new Date(t);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), weekday: d.getUTCDay() };
}

function inDateRange(r: DateRange, p: DayParts): boolean {
  if (r.from.month === null || r.to.month === null) {
    const lo = r.from.day;
    const hi = r.to.day;
    return lo <= hi ? p.day >= lo && p.day <= hi : p.day >= lo || p.day <= hi;
  }
  const key = p.month * 32 + p.day;
  const lo = r.from.month * 32 + r.from.day;
  const hi = r.to.month * 32 + r.to.day;
  return lo <= hi ? key >= lo && key <= hi : key >= lo || key <= hi;
}

type DayMatch = "yes" | "no" | "maybe";

function isoDay(p: DayParts): string {
  return `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

function isHoliday(p: DayParts, cal: HolidayCalendar | null | undefined): boolean | null {
  if (cal === null || cal === undefined) return null;
  if (typeof cal === "function") return cal({ year: p.year, month: p.month, day: p.day });
  const key = isoDay(p);
  if (cal instanceof Set) return cal.has(key);
  return (cal as readonly string[]).includes(key);
}

function dayMatches(c: RecurringClause, p: DayParts, opts: EvaluateOptions): DayMatch {
  if (c.weekdays.length > 0 && !c.weekdays.includes(p.weekday)) return "no";
  if (c.excludedWeekdays.includes(p.weekday)) return "no";
  if (c.dates.length > 0 && !c.dates.some((r) => inDateRange(r, p))) return "no";
  if (c.excludedDates.some((r) => inDateRange(r, p))) return "no";
  if (c.holidays === null) return "yes";
  const hol = isHoliday(p, opts.holidays);
  if (hol === null) return "maybe";
  if (c.holidays === "include") return hol ? "yes" : "no";
  return hol ? "no" : "yes";
}

function resolveTime(t: TimeOfDay, p: DayParts, loc: LatLon | null | undefined): number | null {
  if (t.kind === "clock") return t.minutes;
  if (!loc) return null;
  const base = solarEventUtcMinutes(p.year, p.month, p.day, loc.lat, loc.lon, t.kind);
  return base === null ? null : base + t.offsetMinutes;
}

const DAY_MS = 86_400_000;

function evaluateRecurring(c: RecurringClause, at: number, opts: EvaluateOptions): Activity {
  const today = dayParts(at);
  const yesterday = dayParts(at - DAY_MS);
  const minute = Math.floor((at - Date.UTC(today.year, today.month - 1, today.day)) / 60_000);
  const todayMatch = dayMatches(c, today, opts);
  const yesterdayMatch = dayMatches(c, yesterday, opts);
  if (todayMatch === "no" && yesterdayMatch === "no") return "inactive";
  const todayOk = todayMatch !== "no";
  const yesterdayOk = yesterdayMatch !== "no";
  const spans = c.spans.length > 0 ? c.spans : [{ start: { kind: "clock", minutes: 0 }, end: { kind: "clock", minutes: 1440 } } as TimeSpan];
  let unknown = false;
  const hit = (m: DayMatch): Activity | null => {
    if (m === "yes") return "active";
    // The day may be a (non-)holiday: undecidable without a calendar.
    unknown = true;
    return null;
  };
  for (const span of spans) {
    const s0 = resolveTime(span.start, today, opts.location);
    const e0 = resolveTime(span.end, today, opts.location);
    if (s0 === null || e0 === null) {
      unknown = true;
      continue;
    }
    if (s0 === e0 || (s0 === 0 && e0 === 1440)) {
      if (todayOk && hit(todayMatch) === "active") return "active";
      continue;
    }
    if (s0 < e0) {
      if (todayOk && minute >= s0 && minute < e0 && hit(todayMatch) === "active") return "active";
    } else {
      // Overnight span: the part after midnight belongs to the previous day.
      if (todayOk && minute >= s0 && hit(todayMatch) === "active") return "active";
      const ey = resolveTime(span.end, yesterday, opts.location);
      if (yesterdayOk && ey !== null && minute < ey && hit(yesterdayMatch) === "active") return "active";
    }
  }
  return unknown ? "unknown" : "inactive";
}

function evaluateContinuous(c: ContinuousClause, at: number): Activity {
  const p = dayParts(at);
  const minute = Math.floor((at - Date.UTC(p.year, p.month - 1, p.day)) / 60_000);
  const withMonth = c.from.month !== null && c.to.month !== null;
  const key = (withMonth ? p.month * 32 * 1440 : 0) + p.day * 1440 + minute;
  const lo = (withMonth ? (c.from.month ?? 0) * 32 * 1440 : 0) + c.from.day * 1440 + c.from.minutes;
  const hi = (withMonth ? (c.to.month ?? 0) * 32 * 1440 : 0) + c.to.day * 1440 + c.to.minutes;
  const active = lo <= hi ? key >= lo && key < hi : key >= lo || key < hi;
  return active ? "active" : "inactive";
}

/**
 * Evaluates whether a schedule is active at `at`. Returns `unknown` when the
 * answer depends on data the library cannot know (holidays, SR/SS without a
 * location, unparsed tokens).
 */
export function evaluateSchedule(schedule: Schedule, at: Date, opts: EvaluateOptions = {}): Activity {
  const t = at.getTime();
  if (!Number.isFinite(t)) return "unknown";
  if (schedule.clauses.length === 0) return schedule.unparsed.length > 0 ? "unknown" : "active";
  let unknown = false;
  for (const c of schedule.clauses) {
    const r = c.kind === "recurring" ? evaluateRecurring(c, t, opts) : evaluateContinuous(c, t);
    if (r === "active") return "active";
    if (r === "unknown") unknown = true;
  }
  if (schedule.unparsed.length > 0) return "unknown";
  return unknown ? "unknown" : "inactive";
}
