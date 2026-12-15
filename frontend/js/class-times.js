// ============================================================================
// Class times, course edits and Google Calendar links
// ----------------------------------------------------------------------------
// TeachAssist only says which period a course is in (P1–P4). The clock time
// comes from the school's bell times (Guidance → My school, "8:45 AM - 3:05
// PM"): a YRDSB secondary day is four periods with lunch after period 2 and
// five minutes between classes. Anything the estimate gets wrong, the student
// fixes in Manage Courses; those edits (name, room, start, end) are stored per
// account in this browser and win over the estimate everywhere.
// ============================================================================

import { readStudentData, writeStudentData } from "./student-store.js";

const STORE = "course-overrides";
const PASSING = 5; // minutes between classes
const PERIODS = 4;
// Used until the student picks a school in Guidance.
export const DEFAULT_BELL_TIMES = "8:45 AM - 3:05 PM";

// ── Course edits ──
function readAll() {
  try {
    const all = readStudentData(STORE, {});
    return all && typeof all === "object" ? all : {};
  } catch {
    return {}; // no localStorage (tests, private mode)
  }
}
/** The student's edits for one course code ("SNC2D1-8"): { name, room, start, end }. */
export function courseOverride(code) {
  return readAll()[String(code || "").toUpperCase()] || {};
}
/** Merge edits for one course; empty strings remove a field. */
export function saveCourseOverride(code, patch) {
  const key = String(code || "").toUpperCase();
  if (!key) return false;
  const all = readAll();
  const next = { ...all[key], ...patch };
  for (const k of Object.keys(next)) if (!String(next[k] ?? "").trim()) delete next[k];
  if (Object.keys(next).length) all[key] = next;
  else delete all[key];
  try {
    writeStudentData(STORE, all);
    return true;
  } catch {
    return false;
  }
}

// ── Times ──
/** "8:45 AM" / "13:05" → minutes after midnight, or null. */
export function parseClock(text) {
  const m = /^(\d{1,2}):(\d{2})(?:\s*([ap])\.?\s*m\.?)?$/i.exec(String(text || "").trim());
  if (!m) return null;
  let h = +m[1];
  const min = +m[2];
  if (h > 23 || min > 59) return null;
  const ap = (m[3] || "").toLowerCase();
  if (ap && (h < 1 || h > 12)) return null;
  if (ap === "p" && h < 12) h += 12;
  if (ap === "a" && h === 12) h = 0;
  return h * 60 + min;
}
/** 525 → "08:45" (the value an <input type="time"> takes). */
export function toInputTime(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}
/** 525 → "8:45" (the label; AM/PM is obvious for a school day). */
export function fmtClock(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")}`;
}

/**
 * Each period's { start, end } (minutes) for a school day like
 * "8:45 AM - 3:05 PM".
 *   • 4 periods: 75 minutes each when that leaves a 35–80 minute lunch after
 *     period 2; otherwise they share what's left after a 55 minute lunch.
 *   • 5+ periods (TeachAssist sometimes lists lunch as its own period, e.g.
 *     "LUNCH-4" in P3): `lunch` names that period; the classes stay 75
 *     minutes and lunch gets the rest. Without a lunch period the day is
 *     split evenly.
 */
export function periodTimes(bellTimes = DEFAULT_BELL_TIMES, { count = PERIODS, lunch = 0 } = {}) {
  const [a, b] = String(bellTimes || "").split(/\s[-–~]\s|\sto\s/i);
  let start = parseClock(a);
  let end = parseClock(b);
  if (start == null || end == null || end - start < 240) {
    [start, end] = String(DEFAULT_BELL_TIMES).split(" - ").map(parseClock);
  }
  const day = end - start;
  const n = Math.max(PERIODS, Math.min(8, count || PERIODS));
  const lengths = [];
  const gaps = [];
  if (n === PERIODS) {
    let length = 75;
    let lunchLen = day - n * length - 2 * PASSING;
    if (lunchLen < 35 || lunchLen > 80) {
      lunchLen = 55;
      length = Math.floor((day - lunchLen - 2 * PASSING) / n);
    }
    for (let i = 0; i < n; i++) {
      lengths.push(length);
      gaps.push(i === 1 ? lunchLen : PASSING);
    }
  } else {
    const lunchLen = day - (n - 1) * 75 - (n - 1) * PASSING;
    const even = Math.floor((day - (n - 1) * PASSING) / n);
    for (let i = 0; i < n; i++) {
      lengths.push(lunch >= 1 && lunch <= n && lunchLen >= 30 && lunchLen <= 90 ? (i === lunch - 1 ? lunchLen : 75) : even);
      gaps.push(PASSING);
    }
  }
  const out = [];
  let t = start;
  for (let i = 0; i < n; i++) {
    out.push({ start: t, end: t + lengths[i] });
    t += lengths[i] + gaps[i];
  }
  out[n - 1].end = end; // the last bell is the day's end
  return out;
}

/** "P3" → 3; 0 when there's no period number. */
export const periodNumber = (period) => parseInt(String(period || "").replace(/\D/g, ""), 10) || 0;

/**
 * A course's class time: { start, end, estimated } in minutes, or null when
 * the period is unknown and nothing was entered. `layout` is
 * { count, lunch } for periodTimes.
 */
export function classTime(code, period, bellTimes, layout) {
  const o = courseOverride(code);
  const n = periodNumber(period);
  const est = n ? periodTimes(bellTimes, layout)[n - 1] : null;
  const start = parseClock(o.start) ?? est?.start;
  const end = parseClock(o.end) ?? est?.end;
  if (start == null || end == null || end <= start) return null;
  return { start, end, estimated: !(o.start && o.end) };
}

// ── Google Calendar ──
const ymd = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
const stamp = (d, minutes) => `${ymd(d)}T${toInputTime(minutes).replace(":", "")}00`;

/**
 * When the class repeats from and until. Known term dates win; otherwise the
 * Ontario semester we're in (Feb–Jun, or Sep–Jan) starting today.
 */
export function classRange(term, now = new Date()) {
  let first;
  let last;
  if (term) {
    first = new Date(term.start);
    first = new Date(first.getUTCFullYear(), first.getUTCMonth(), first.getUTCDate());
    last = new Date(term.end);
    last = new Date(last.getUTCFullYear(), last.getUTCMonth(), last.getUTCDate());
  } else {
    first = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const m = now.getMonth(); // 0 = Jan
    last = m >= 1 && m <= 5 ? new Date(now.getFullYear(), 5, 26) : new Date(now.getFullYear() + (m >= 6 ? 1 : 0), 0, 31);
  }
  // Roll a weekend start forward to Monday. Holidays need manual review.
  while (first.getDay() === 0 || first.getDay() === 6) first.setDate(first.getDate() + 1);
  // At a semester boundary, never export a recurrence ending before it begins.
  if (!term && last < first) last = new Date(first);
  return { first, last };
}

/** A Google Calendar "add event" link for a class repeating on weekdays. */
export function googleCalendarUrl({ title, room = "", details = "", start, end, term = null, now = new Date() }) {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end >= 1440 || end <= start) return "";
  const { first, last } = classRange(term, now);
  if (!(last >= first)) return "";
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: title,
    dates: `${stamp(first, start)}/${stamp(first, end)}`,
    ctz: "America/Toronto",
    recur: `RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;UNTIL=${ymd(last)}T235959Z`,
  });
  if (room) params.set("location", room);
  if (details) params.set("details", details);
  return `https://calendar.google.com/calendar/render?${params}`;
}
