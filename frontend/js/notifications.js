import { readStudentData, writeStudentData } from './student-store.js';
import { getCourses, isDemo, isLoggedIn, loginScope } from './ta-client.js';
import { marksHidden } from './motion.js';

import { preferences } from './personalization.js';
import { dueReminders, markReminderBatch, calendarSettings } from './calendar-store.js';
import { appLocked } from './app-lock.js';

export const permissionState = () =>
  typeof window !== 'undefined' && window.isSecureContext && window.Notification
    ? window.Notification.permission : 'unsupported';

// minChange: only alert for marks that move at least this many points.
// belowGoal: alert when a course drops under its Dreams goal (or the overall target).
// quiet: no device notifications between quietFrom and quietTo (in-app notices still show).
export const notificationDefaults = { marks: false, private: true, unavailable: false, unchanged: false,
  minChange: 0, belowGoal: false, quiet: false, quietFrom: '22:00', quietTo: '07:00' };
export function notificationPreferences() { return { ...notificationDefaults, ...readStudentData('notifications', {}) }; }
export function saveNotificationPreferences(patch) { writeStudentData('notifications', { ...notificationPreferences(), ...patch }); }
/** True when `c` is a real move of at least `min` points (a brand-new mark always counts). */
const bigEnough = (c, min) => c.before == null || !(min > 0) || Math.abs(c.mark - c.before) >= min;
/** The goal a course is measured against: its own Dreams goal, else the overall target. */
const goalFor = (c, prefs) => prefs.goals?.[c.code] ?? prefs.target;
const isBelowGoal = (c, prefs) => {
  const goal = goalFor(c, prefs);
  return prefs.belowGoal && c.kind === 'changed' && typeof goal === 'number' && c.mark < goal && !(c.before != null && c.before < goal);
};

export function notificationMessage(changes, prefs) {
  const selected = changes.filter(c => c.kind === 'changed'
    ? (prefs.marks && bigEnough(c, prefs.minChange)) || isBelowGoal(c, prefs)
    : prefs.unavailable);
  if (!selected.length) return null;
  if (prefs.private || marksHidden()) return 'Your course information has changed. Open TeachAssist to view it.';
  return selected.map(c => {
    if (c.kind === 'unavailable') return `${c.code}: mark is now unavailable.`;
    const line = `${c.code}: ${c.before == null ? 'new mark' : c.before.toFixed(1) + '%'} → ${c.mark.toFixed(1)}%`;
    return isBelowGoal(c, prefs) ? `${line} (below your ${goalFor(c, prefs)}% goal)` : line;
  }).join('\n');
}

/** Minutes since midnight for "HH:MM"; null when it isn't a time. */
const minutesOf = (t) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || ''));
  return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : null;
};
/** True inside the quiet hours (which may wrap past midnight, e.g. 22:00 → 07:00). */
export function inQuietHours(prefs, date = new Date()) {
  if (!prefs.quiet) return false;
  const from = minutesOf(prefs.quietFrom), to = minutesOf(prefs.quietTo);
  if (from == null || to == null || from === to) return false;
  const now = date.getHours() * 60 + date.getMinutes();
  return from < to ? now >= from && now < to : now >= from || now < to;
}

export async function notify(title, body, deviceBody = body) {
  const account = loginScope();
  window.dispatchEvent(new CustomEvent('ta:notice', { detail: { title, body } }));
  if (permissionState() !== 'granted') return;
  if (inQuietHours(notificationPreferences())) return; // the in-app notice above still shows
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (account !== loginScope() || !isLoggedIn() || appLocked()) return;
    if (registration) await registration.showNotification(title, { body: deviceBody, icon: 'icons/icon-192.png', tag: 'teachassist' });
    else new Notification(title, { body: deviceBody, tag: 'teachassist' });
  } catch { /* The in-page notice remains available on unsupported browsers. */ }
}
// The page has one notice and the OS replaces notifications with the same tag.
// Show one summary so simultaneous reminders don't silently overwrite each other.
let lastUnstoredBatch = '';
export function checkCalendarReminders(now = new Date()) {
  const settings = calendarSettings();
  const due = dueReminders(now, settings);
  if (!due.length || appLocked()) return;
  const batch = JSON.stringify([loginScope(), due.map(({ event, leads }) => [event.id, event.updatedAt, leads])]);
  if (batch !== lastUnstoredBatch) {
    const title = due.length === 1 ? 'Calendar reminder' : `${due.length} calendar reminders`;
    const lines = due.slice(0, 3).map(({ event, days }) => {
      const when = days === 0 ? 'is today' : days === 1 ? 'is tomorrow' : `is in ${days} days`;
      const date = new Date(event.date + 'T00:00').toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
      return `${event.title} ${when} (${date}).`;
    });
    if (due.length > lines.length) lines.push(`See ${due.length - lines.length} more in Calendar.`);
    const body = lines.join(' ');
    const privateAlert = notificationPreferences().private || marksHidden();
    if (settings.push) void notify(title, body, privateAlert ? 'Open TeachAssist to check your calendar.' : body);
    else window.dispatchEvent(new CustomEvent('ta:notice', { detail: { title, body } }));
  }
  try {
    markReminderBatch(due);
    lastUnstoredBatch = '';
  } catch {
    // Keep the dashboard usable with full storage and retry without repeating the alert.
    lastUnstoredBatch = batch;
  }
}
export function startNotificationChecks() {
  window.addEventListener('ta:marks-checked', e => {
    const { previous, changes, checked, stale } = e.detail;
    if (!previous || stale) return;
    const { target, goals } = preferences();
    const prefs = { ...notificationPreferences(), target, goals };
    const message = notificationMessage(changes, prefs);
    if (message) void notify('TeachAssist update', message);
    else if (checked && !changes.length && prefs.marks && prefs.unchanged)
      void notify('TeachAssist checked', 'No mark changes were found.');
  });
  let checking = false, lastCheck = Date.now();
  setInterval(async () => {
    if (document.hidden || !isLoggedIn() || appLocked()) return;
    checkCalendarReminders();
    const prefs = notificationPreferences();
    if (isDemo() || checking || !(prefs.marks || prefs.unavailable || prefs.belowGoal) || Date.now() - lastCheck < 5 * 60000) return;
    checking = true;
    lastCheck = Date.now();
    try { await getCourses({ refresh: true }); }
    catch { /* A failed check is not a mark change or an unchanged result. */ }
    finally { checking = false; }
  }, 30000);
  checkCalendarReminders();
}
