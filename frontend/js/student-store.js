import { deviceStore, demoSession } from './device-store.js';

// Personal tools stay in this browser, separated by account and demo mode.
// A shared-computer sign-in keeps them in this tab only (device-store.js).
export function accountKey() {
  return demoSession() ? 'demo' : deviceStore().getItem('ta_student_number') || 'guest';
}
export function readStudentData(name, fallback) {
  try { return JSON.parse(deviceStore().getItem(`ta-tools:${accountKey()}:${name}`)) ?? fallback; }
  catch { return fallback; }
}
export function writeStudentData(name, value) {
  deviceStore().setItem(`ta-tools:${accountKey()}:${name}`, JSON.stringify(value));
}
/** Remove everything this browser keeps for one student (settings, goals, history, profile). */
export function forgetStudentData(studentNumber) {
  if (!studentNumber) return;
  for (const store of [localStorage, deviceStore()]) {
    const keys = [];
    for (let i = 0; i < store.length; i++) keys.push(store.key(i));
    for (const key of keys) {
      if (key === `ta-personal:${studentNumber}` || key?.startsWith(`ta-tools:${studentNumber}:`)) store.removeItem(key);
    }
  }
}

/** Postgres and browser timestamps can represent the same instant differently. */
export const editTime = (value) => Date.parse(value) || 0;
export function nextEdit(previous) {
  return new Date(Math.max(Date.now(), editTime(previous) + 1)).toISOString();
}
