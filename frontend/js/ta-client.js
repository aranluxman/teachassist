// ============================================================================
// TeachAssist client — student sign-in + account-scoped live data
// ----------------------------------------------------------------------------
// Signs you in by POSTing your student number + password to the Worker, which
// logs into ta.yrdsb.ca and returns your marks. The Worker answers with a
// sealed credential (a "locked box" only it can open); this device keeps that
// box and the student number, never the password. Sign Out clears them.
// Sign-in always goes to this site's own backend.
//
// Returned course shape (from the Worker):
//   { code, name, currentMark, midterm, evaluations: [{ name, category, percent, weight }] }
// ============================================================================

import { requestSignal } from "./request-signal.js";
import { deviceStore, isSharedDevice, demoSession } from "./device-store.js";
import { readHistory, recordSnapshot, realMark, categorySummary, courseItems, diffItems, reasonPull, inSnapshotTerm } from "./history.js";
import { courseTerm } from "./term.js";
import { WORKER_URL } from "./config.js";
import { DEMO_COURSES, DEMO_SCRAPED_AT } from "./demo-data.js";
import { readStudentData, writeStudentData } from "./student-store.js";
import { createDeviceSignIn, encryptDeviceCredential, unlockDeviceCredential } from "./device-sign-in.js";

const LS = {
  url: "ta_worker_url", // legacy custom server; cleared, never used
  num: "ta_student_number",
  login: "ta_login_generation", // changes only on a new sign-in, never on refresh
  pass: "ta_password", // legacy only, remove without reading
  cred: "ta_cred",
  demo: "ta_demo_mode",
  protected: "ta_device_signin",
  unlocked: "ta_device_signin_unlocked",
  expired: "ta_device_signin_expired", // student whose saved login TeachAssist stopped accepting
};

let cacheAccount = null;
let cache = null; // last fetched courses (this page load)
let cachedAt = null; // ISO time of the active student’s successful refresh
let savedCopyAt = null; // set when TeachAssist had no marks and the last saved copy is shown
let inflight = null; // the TeachAssist request in progress, shared by every screen
let authRevision = 0;

/** When the marks currently on screen were scraped (ISO string), or null. */
export function lastSyncedAt() {
  return cachedAt;
}
/** True when TeachAssist returned nothing and these are the last saved marks. */
export function showingSavedCopy() {
  return !!savedCopyAt;
}

// ---- per-device settings ---------------------------------------------------
/** This site's own backend. Old saved servers and API keys are cleared, so a
 *  stored address can never send a student's password anywhere else. */
export function workerUrl() {
  if (localStorage.getItem(LS.url) || localStorage.getItem("ta_api_key")) {
    localStorage.removeItem(LS.url);
    localStorage.removeItem("ta_api_key");
  }
  return WORKER_URL;
}
export function studentNumber() {
  return deviceStore().getItem(LS.num) || "";
}
/** Tie asynchronous work to the login that started it, including across tabs. */
export function loginScope() {
  if (isDemo()) return "demo";
  const student = studentNumber();
  if (!student) return "";
  return `${isSharedDevice() ? "tab" : "device"}:${student}:${deviceStore().getItem(LS.login) || ""}`;
}

/** Older versions saved unsealed passwords. Ask for a fresh sign-in instead. */
export function clearLegacyPasswords() {
  localStorage.removeItem(LS.pass);
  sessionStorage.removeItem(LS.pass);
}
function readDeviceSignIn(raw = localStorage.getItem(LS.protected)) {
  try {
    const record = JSON.parse(raw);
    return record?.version === 1 && record.student && record.id && record.generation ? record : null;
  } catch { return null; }
}
function activeDeviceSignIn() {
  const record = isSharedDevice() ? null : readDeviceSignIn();
  return record?.student === studentNumber() ? record : null;
}
function protectionIdentity(record) {
  return record ? `${record.id}:${record.generation}` : "";
}
function sealedCred() {
  const record = activeDeviceSignIn();
  if (record) {
    const prefix = `${protectionIdentity(record)}:`;
    const unlocked = sessionStorage.getItem(LS.unlocked);
    return unlocked?.startsWith(prefix) ? unlocked.slice(prefix.length) : "";
  }
  return deviceStore().getItem(LS.cred) || "";
}
export function isLoggedIn() {
  return isDemo() || !!(studentNumber() && sealedCred());
}
function storeUnlockedCredential(record, cred) {
  sessionStorage.setItem(LS.unlocked, `${protectionIdentity(record)}:${cred}`);
  discardUnprotectedCredentials();
}
function discardUnprotectedCredentials() {
  localStorage.removeItem(LS.pass);
  localStorage.removeItem(LS.cred);
  sessionStorage.removeItem(LS.pass);
}
function keepCredential(cred) {
  if (!cred) throw new Error("Sign-in could not be saved securely. Please contact the site owner.");
  deviceStore().setItem(LS.cred, cred);
}

export function deviceSignInEnabled() {
  return !isDemo() && !!activeDeviceSignIn();
}

export function canEnableDeviceSignIn() {
  return !isDemo() && !isSharedDevice() && !!studentNumber() && !!sealedCred();
}

export function canUnlockDeviceSignIn() {
  return !isDemo() && !!activeDeviceSignIn()?.box && !needsPassword();
}

/** True when TeachAssist stopped accepting the saved login: only the password helps. */
export function needsPassword() {
  return !!studentNumber() && localStorage.getItem(LS.expired) === studentNumber();
}

/** Device sign-in is set up and this tab hasn't been unlocked yet. */
export function deviceSignInLocked() {
  return canUnlockDeviceSignIn() && !sealedCred();
}

function ensureCurrent(revision, identity, student) {
  if (revision !== authRevision || (!isSharedDevice() && identity !== protectionIdentity(readDeviceSignIn())) ||
    (student != null && student !== studentNumber())) {
    throw new Error("Your sign-in changed. Try again.");
  }
}

export async function enableDeviceSignIn() {
  if (!canEnableDeviceSignIn() || deviceSignInEnabled()) return;
  const revision = authRevision;
  const identity = protectionIdentity(readDeviceSignIn());
  const student = studentNumber();
  const cred = sealedCred();
  let record = await createDeviceSignIn(student, cred);
  ensureCurrent(revision, identity, student);
  // A marks refresh may have completed while the device prompt was open.
  const latest = sealedCred();
  if (latest !== cred) record = { ...record, box: await encryptDeviceCredential(record, latest) };
  ensureCurrent(revision, identity, student);
  sessionStorage.setItem(LS.unlocked, `${protectionIdentity(record)}:${latest}`);
  localStorage.setItem(LS.protected, JSON.stringify(record));
  discardUnprotectedCredentials();
  authRevision++;
}

export function disableDeviceSignIn() {
  const cred = sealedCred();
  if (!deviceSignInEnabled() || !cred) return;
  keepCredential(cred);
  localStorage.removeItem(LS.protected);
  sessionStorage.removeItem(LS.unlocked);
  authRevision++;
}

/**
 * Lock without leaving the page: forget this tab's unlocked copy of the login
 * (the encrypted box stays on the device) and drop the marks held in memory.
 * A new generation makes any request still in flight discard its answer.
 */
export function sealDeviceSignIn() {
  const record = activeDeviceSignIn();
  if (!record) return false;
  localStorage.setItem(LS.protected, JSON.stringify({ ...record, generation: crypto.randomUUID() }));
  sessionStorage.removeItem(LS.unlocked);
  sessionStorage.removeItem(`ta-session:${workerUrl()}:${studentNumber()}`);
  authRevision++;
  cache = null;
  return true;
}

/** TeachAssist rejected the saved login: lock it and ask for the password. */
export function lockDeviceSignIn() {
  if (!sealDeviceSignIn()) return;
  localStorage.setItem(LS.expired, studentNumber());
  window.location.replace("index.html");
}

/**
 * Open the encrypted box with Face ID / fingerprint, on this device only. No
 * network: the app's normal refresh checks the login with TeachAssist next.
 */
export async function unlockDeviceSignInLocally() {
  const record = activeDeviceSignIn();
  if (!record?.box || isDemo() || needsPassword()) throw new Error("Sign in with your TeachAssist password first.");
  const revision = ++authRevision;
  const identity = protectionIdentity(record);
  const cred = await unlockDeviceCredential(record);
  ensureCurrent(revision, identity, record.student);
  storeUnlockedCredential(record, cred);
}

// ---- demo mode ---------------------------------------------------------------
/** True when browsing the bundled TeachAssist snapshot instead of live marks. */
export function isDemo() {
  return demoSession();
}
/** Enter demo mode: browse the bundled snapshot without signing in. */
export function enterDemo() {
  authRevision++;
  sessionStorage.setItem(LS.demo, "1");
  cacheAccount = null;
  savedCopyAt = null;
  cache = DEMO_COURSES;
  cachedAt = DEMO_SCRAPED_AT;
  saveSnapshot(DEMO_COURSES);
}

// ---- marks helpers ---------------------------------------------------------
/**
 * The mark to show for a course: the current mark (live, or the last saved
 * one), else an estimate from posted assignments, else the midterm, else null.
 * A bare course-level 0% is a placeholder. An explicit scored 0 out of
 * a positive possible score can still yield a real assignment estimate.
 */
export function displayMark(c) {
  const kind = markKind(c);
  if (kind === "current") return realMark(c.currentMark);
  if (kind === "midterm") return realMark(c.midterm);
  return kind === "estimate" ? estimatedMark(c) : null;
}
/**
 * Real assignments carry per-strand marks. Category summary rows don't, and
 * include 0% for parts not done yet, so they can't outrank a midterm.
 */
const hasAssignments = (c) => Array.isArray(c?.evaluations) && c.evaluations.some((e) => Array.isArray(e?.strands) && e.strands.length);
/**
 * When TeachAssist hides the mark ("Please see teacher") but lists marked
 * work, estimate it the way TeachAssist does: average each category
 * (K/T/C/A, or each expectation) by its weights, then average the categories.
 * Weight-0 (formative) work only counts when nothing else is weighted.
 */
export function estimatedMark(c) {
  const evals = Array.isArray(c?.evaluations) ? c.evaluations : [];
  // The summary fallback has one row per category, with the actual
  // category weight. A zero in that table can be an unposted final.
  // Keep genuine zero scores on individual assignments in the calculation.
  if (categorySummary(evals)) {
    let sum = 0, total = 0;
    for (const row of evals) {
      if (realMark(row.percent) == null) continue;
      const share = row.courseWeight ?? row.weight;
      const weight = Number.isFinite(share) && share >= 0 ? share : 1;
      sum += row.percent * weight;
      total += weight;
    }
    return total ? Math.round((sum / total) * 10) / 10 : null;
  }
  const groups = new Map();
  for (const e of evals) {
    const parts = Array.isArray(e?.strands) && e.strands.length ? e.strands : [e];
    for (const p of parts) {
      if (typeof p?.percent !== "number" || !Number.isFinite(p.percent)) continue;
      const key = String(p.category || "Other");
      const w = Number.isFinite(p.weight) && p.weight >= 0 ? p.weight : 1;
      const g = groups.get(key) || { sum: 0, w: 0, plain: 0, n: 0 };
      g.sum += p.percent * w; g.w += w; g.plain += p.percent; g.n += 1;
      groups.set(key, g);
    }
  }
  if (!groups.size) return null;
  // Like TeachAssist: once anything is weighted, categories that only hold
  // "no weight" work don't count at all.
  const all = [...groups.values()];
  const weighted = all.filter((g) => g.w > 0);
  const avgs = (weighted.length ? weighted : all).map((g) => (g.w > 0 ? g.sum / g.w : g.plain / g.n));
  return Math.round((avgs.reduce((a, b) => a + b, 0) / avgs.length) * 10) / 10;
}
/** "current" / "estimate" / "midterm" / "" — which value displayMark returned. */
export function markKind(c) {
  if (realMark(c?.currentMark) != null) return "current";
  const estimate = estimatedMark(c);
  if (hasAssignments(c)) {
    if (realMark(estimate) != null) return "estimate";
    const scoredZero = estimate === 0 && c.evaluations.some((e) =>
      Array.isArray(e?.strands) && e.strands.some((s) =>
        s?.percent === 0 && s.mark === 0 && Number.isFinite(s.outOf) && s.outOf > 0));
    if (scoredZero) return "estimate";
  }
  if (realMark(c?.midterm) != null) return "midterm";
  return realMark(estimate) != null ? "estimate" : "";
}
/** Name the number shown, even when a backup contains only an estimate. */
export function savedMark(course, kind = markKind(course)) {
  return !!kind && !!(course.saved || (kind === "estimate" && course.evaluationsSaved));
}
export function markSource(course, kind = markKind(course)) {
  if (!kind) return "";
  const saved = savedMark(course, kind);
  if (kind === "estimate") return saved ? "Saved estimate" : "Estimated mark";
  if (kind === "midterm") return saved ? "Saved midterm" : "Midterm mark";
  return saved ? "Last saved mark" : "Current mark";
}
/** Simple average of every course's display mark. */
export function overallAverage(courses) {
  const m = (courses || []).map(displayMark).filter((x) => x != null);
  return m.length ? m.reduce((a, b) => a + b, 0) / m.length : null;
}

export function sessionToken() {
  if (isDemo() || !studentNumber() || (activeDeviceSignIn() && !sealedCred())) return "";
  return sessionStorage.getItem(`ta-session:${workerUrl()}:${studentNumber()}`) || "";
}

// Only replace a readable dashboard with a complete course list.
function validCourses(list) {
  return Array.isArray(list) && list.every(c =>
    c && (typeof c.code === "string" || typeof c.name === "string") &&
    (c.evaluations == null || (Array.isArray(c.evaluations) && c.evaluations.every(e => e && typeof e === "object"))));
}

// ---- network ---------------------------------------------------------------
/** `secret` is { password } on sign-in, or { cred } (the sealed box) on refresh.
 *  `quick: true` asks for the course list only, without any assignments. */
async function postMarks(username, secret) {
  const url = workerUrl();
  if (!url) throw new Error("Sign-in is not configured. Please contact the site owner.");
  let res;
  try {
    res = await fetch(url + "/api/marks", {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({ username, ...secret }),
      signal: requestSignal(60000),
    });
  } catch {
    throw new Error("Couldn't connect to TeachAssist. Check your connection and try again.");
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON */
  }
  if (res.status === 401 && body?.error === "Unauthorized") {
    throw new Error("This sign-in server is out of date. Use Reset sign-in connection below, then try again.");
  }
  if (typeof body?.code === "string" && body.code.startsWith("TA_") && typeof body.error === "string") {
    const error = new Error(body.error);
    error.code = body.code;
    // Secret-free sign-in steps (no passwords, student numbers or cookie values).
    if (Array.isArray(body.trace)) error.trace = body.trace.filter((line) => typeof line === "string").slice(0, 20);
    throw error;
  }
  if (res.status === 401) throw new Error(body?.error || "TeachAssist could not complete sign-in. Please try again.");
  if (res.status === 404 || res.status === 405 || (res.ok && !Array.isArray(body))) {
    throw new Error("The website’s sign-in service is not available yet. Please ask the site owner to redeploy the latest website version.");
  }
  if (!res.ok) throw new Error((body && body.error) || `The sign-in service couldn't reach TeachAssist (HTTP ${res.status}). This isn't about your password. Try again in a few minutes.`);
  if (!validCourses(body)) throw new Error("TeachAssist sent incomplete course data. Try refreshing again.");
  return {
    courses: body,
    savedAt: res.headers.get("X-TeachAssist-Saved-At"),
    cred: res.headers.get("X-TeachAssist-Cred") || "",
    token: res.headers.get("X-TeachAssist-Session"),
  };
}

/**
 * A new one-hour session token for Ask AI and cloud saving, or "". It comes
 * from the saved login alone, so those keep working while TeachAssist is down.
 * Only a login the server can't renew that way falls back to a full refresh.
 */
export async function renewSession() {
  if (isDemo() || !isLoggedIn()) return "";
  const scope = loginScope();
  const student = studentNumber();
  let token = "";
  try {
    const res = await fetch(`${workerUrl()}/api/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: student, cred: sealedCred() }),
      signal: requestSignal(8000),
    });
    const body = res.ok ? await res.json() : null;
    if (typeof body?.token === "string") token = body.token;
  } catch { /* fall back below */ }
  if (scope !== loginScope() || !isLoggedIn()) return "";
  if (token) {
    try { sessionStorage.setItem(`ta-session:${workerUrl()}:${student}`, token); } catch { /* used once instead */ }
    return token;
  }
  await getCourses({ refresh: true }).catch(() => {});
  return scope === loginScope() ? sessionToken() : "";
}

/** A deletion retry must not start a background marks backup of its own. */
export async function deletionToken() {
  if (isDemo() || !isLoggedIn()) return "";
  const scope = loginScope();
  const result = await postMarks(studentNumber(), { cred: sealedCred(), quick: true });
  return scope === loginScope() && isLoggedIn() ? result.token || "" : "";
}

export function resetSignInService() {
  localStorage.removeItem(LS.url);
  localStorage.removeItem("ta_api_key");
  cache = null;
  cachedAt = null;
}

/** Sign in: validates the credentials by fetching marks, then stores them. */
export async function login(num, pass) {
  const username = num.trim();
  clearLegacyPasswords();
  const revision = ++authRevision;
  const scope = loginScope();
  const loginId = crypto.randomUUID();
  const previous = isSharedDevice() ? null : readDeviceSignIn();
  const identity = protectionIdentity(previous);
  const result = await postMarks(username, { password: pass, quick: true });
  ensureCurrent(revision, identity);
  if (scope !== loginScope()) throw new Error("Your sign-in changed. Try again.");
  if (!result.cred) throw new Error("Sign-in could not be saved securely. Please contact the site owner.");
  let record;
  if (previous?.student === username) {
    record = { ...previous, generation: crypto.randomUUID(), box: await encryptDeviceCredential(previous, result.cred) };
    ensureCurrent(revision, identity);
    if (scope !== loginScope()) throw new Error("Your sign-in changed. Try again.");
  }

  // Stage the sealed credential and token before publishing the account number.
  // If storage fills up, no partial login can be paired with a previous student.
  const storage = deviceStore();
  const prior = studentNumber();
  const tokenKey = (student) => `ta-session:${workerUrl()}:${student}`;
  cache = cacheAccount = inflight = cachedAt = savedCopyAt = null;
  try {
    storage.removeItem(LS.num);
    if (prior) sessionStorage.removeItem(tokenKey(prior));
    sessionStorage.removeItem(tokenKey(username));
    sessionStorage.removeItem(LS.unlocked);
    if (record) {
      localStorage.setItem(LS.protected, JSON.stringify(record));
      storeUnlockedCredential(record, result.cred);
    } else {
      keepCredential(result.cred);
      if (previous) localStorage.removeItem(LS.protected);
    }
    if (result.token) sessionStorage.setItem(tokenKey(username), result.token);
    storage.setItem(LS.login, loginId);
    sessionStorage.removeItem(LS.demo);
    localStorage.removeItem(LS.demo);
    if (!isSharedDevice()) localStorage.removeItem(LS.expired);
    storage.setItem(LS.num, username);
  } catch {
    storage.removeItem(LS.num);
    storage.removeItem(LS.login);
    storage.removeItem(LS.cred);
    sessionStorage.removeItem(LS.unlocked);
    sessionStorage.removeItem(tokenKey(username));
    throw new Error("Couldn’t finish signing in. Check available browser storage and try again.");
  }
  return acceptMarks({ ...result, token: null });
}

/** Open the local box with the passkey, then validate it with the Worker. */
export async function unlockDeviceSignIn() {
  const record = activeDeviceSignIn();
  if (!record?.box || isDemo()) throw new Error("Sign in with your TeachAssist password first.");
  const revision = ++authRevision;
  const identity = protectionIdentity(record);
  const cred = await unlockDeviceCredential(record);
  ensureCurrent(revision, identity, record.student);
  const result = await postMarks(record.student, { cred, quick: true });
  await keepProtectedRefresh(record, result.cred, cred, revision);
  return acceptMarks(result);
}

function acceptMarks({ courses, savedAt, token }, { refresh = false, useLastMarks = false } = {}) {
  if (token) sessionStorage.setItem(`ta-session:${workerUrl()}:${studentNumber()}`, token);
  // A quick sign-in (no assignments yet) is only a starting picture for the app,
  // which loads the rest as it opens. It is never live marks or history.
  if (courses.some((c) => c?.evaluationsPending)) {
    keepLastMarks(courses, new Date().toISOString());
    return courses;
  }
  savedCopyAt = savedAt;
  cache = savedAt ? savedRows(courses) : useLastMarks ? withLastRealMarks(courses) : courses;
  cacheAccount = loginScope();
  cachedAt = savedCopyAt || new Date().toISOString();
  if (!savedCopyAt) saveSnapshot(cache, { checked: refresh });
  keepLastMarks(cache);
  return cache;
}

async function keepProtectedRefresh(record, renewed, previous, revision) {
  const box = renewed ? await encryptDeviceCredential(record, renewed) : record.box;
  ensureCurrent(revision, protectionIdentity(record), record.student);
  if (renewed) localStorage.setItem(LS.protected, JSON.stringify({ ...record, box }));
  storeUnlockedCredential(record, renewed || previous);
}

/** Get only the active student's marks; the shared owner cache is never read. */
export async function getCourses({ refresh = false } = {}) {
  if (isDemo()) {
    cache = DEMO_COURSES;
    cachedAt = DEMO_SCRAPED_AT;
    saveSnapshot(cache);
    return cache;
  }
  if (!isLoggedIn()) throw new Error("Not signed in.");
  const account = loginScope();
  if (cache && cacheAccount === account && !refresh) return cache;
  // Opening a course while the Courses screen is still loading reuses that
  // request instead of signing in to TeachAssist a second time.
  if (inflight?.account === account) return inflight.promise;
  const promise = fetchCourses(account, refresh).finally(() => { if (inflight?.promise === promise) inflight = null; });
  inflight = { account, promise };
  return promise;
}

async function fetchCourses(account, refresh) {
  // Only a sealed login may be reused on refresh.
  const revision = authRevision;
  const student = studentNumber();
  const scope = loginScope();
  const record = activeDeviceSignIn();
  const identity = protectionIdentity(readDeviceSignIn());
  const cred = sealedCred();
  if (!cred) throw new Error("Please sign in again.");
  let result;
  try {
    result = await postMarks(student, { cred });
  } catch (err) {
    if (err.code === "TA_CRED_EXPIRED" && scope === loginScope() && !isDemo() && revision === authRevision && account === loginScope() &&
      (isSharedDevice() || identity === protectionIdentity(readDeviceSignIn()))) {
      if (record && protectionIdentity(activeDeviceSignIn()) === protectionIdentity(record)) lockDeviceSignIn();
      else if (!record) signOut();
    }
    throw err;
  }
  if (scope !== loginScope()) throw new Error("Your sign-in changed. Try again.");
  ensureCurrent(revision, identity, student);
  if (record) await keepProtectedRefresh(record, result.cred, cred, revision);
  else if (result.cred) keepCredential(result.cred);
  return acceptMarks(result, { refresh, useLastMarks: true });
}

/**
 * A course TeachAssist shows with no mark (or 0%, or only a midterm), that the
 * server had no saved mark for either, gets the last real mark this device recorded for it,
 * flagged `saved` so the card says "Last saved mark".
 */
export function lastRealMarks(courses, snapshots) {
  if (!Array.isArray(courses)) return courses;
  return courses.map((c) => {
    const kind = c ? markKind(c) : "current";
    if (kind === "current" || kind === "estimate") return c;
    const midterm = realMark(c.midterm);
    const start = courseTerm(c)?.start;
    for (let i = snapshots.length - 1; i >= 0; i--) {
      if (!inSnapshotTerm(snapshots[i], c.code, start)) continue;
      const source = snapshots[i].kinds?.[c.code];
      if (source && source !== "current") continue;
      const m = realMark(snapshots[i].marks?.[c.code]);
      // History recorded while only the midterm was showing isn't a current mark.
      if (m != null && m !== midterm) return { ...c, currentMark: m, saved: true };
    }
    return c;
  });
}
function withLastRealMarks(courses) {
  try { return lastRealMarks(courses, getSnapshots()); } catch { return courses; }
}

/** True once this page load has live marks for the signed-in student. */
export function hasLiveCourses() {
  return isDemo() || (isLoggedIn() && !!cache && cacheAccount === loginScope());
}

// ---- last saved marks (shown instantly while TeachAssist loads) -------------
const LAST = "last-marks";
function savedRows(courses) {
  return courses.filter(Boolean).map((c) => ({
    ...c, saved: true, evaluationsSaved: !!c.evaluations?.length,
  }));
}

function keepLastMarks(courses, at = cachedAt) {
  try { writeStudentData(LAST, { at, courses }); } catch { /* storage full: not needed to show marks */ }
}
/**
 * The student's last recorded marks without waiting on TeachAssist: this
 * device's copy, else the cloud copy (Supabase). { courses, savedAt } or null.
 */
export async function getSavedCourses() {
  if (isDemo() || !isLoggedIn()) return null;
  const local = readStudentData(LAST, null);
  if (validCourses(local?.courses) && local.courses.length) return { courses: savedRows(local.courses), savedAt: local.at || null };
  const scope = loginScope();
  const num = studentNumber(), cred = sealedCred();
  if (!cred) return null;
  try {
    const res = await fetch(`${workerUrl()}/api/saved-marks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: num, cred }),
      signal: requestSignal(8000),
    });
    const body = res.ok ? await res.json() : null;
    if (scope !== loginScope() || !isLoggedIn() || !validCourses(body?.courses) || !body.courses.length) return null;
    return { courses: savedRows(body.courses), savedAt: body.savedAt || null };
  } catch { return null; }
}

/**
 * Courses to draw a screen with right now: live marks when this page has them,
 * else the last saved ones, so no screen sits blank while TeachAssist is slow
 * or down. The live request still runs; `onLive` gets its courses if this
 * returned saved ones first.
 */
export async function readyCourses(onLive) {
  const live = getCourses();
  if (hasLiveCourses()) return live;
  const backup = getSavedCourses();
  const copy = await Promise.race([backup, live.then(() => null, () => backup)]);
  if (!copy || hasLiveCourses()) return live;
  live.then((courses) => onLive?.(courses), () => {});
  return copy.courses;
}

export function requireLogin() {
  if (!isLoggedIn()) {
    window.location.replace("index.html");
    return false;
  }
  const scope = loginScope();
  const tokenKey = `ta-session:${workerUrl()}:${studentNumber()}`;
  // localStorage is shared between tabs. Stop displaying the previous
  // student's page as soon as another tab signs out or changes accounts.
  let leaving = false;
  const recheck = (event) => {
    if (leaving) return;
    if (event.type === "storage") {
      // Tab-only logins don't share the persistent device credentials.
      if (isSharedDevice() || (isDemo() && sessionStorage.getItem(LS.demo) === "1")) return;
      if (event.key != null && ![LS.num, LS.cred, LS.protected, LS.demo, LS.login, "ta_app_lock"].includes(event.key)) return;
    }
    const protectionChanged = (event.key === LS.protected &&
      protectionIdentity(readDeviceSignIn(event.oldValue)) !== protectionIdentity(readDeviceSignIn(event.newValue))) ||
      event.key === "ta_app_lock";
    if (!protectionChanged && scope === loginScope() && isLoggedIn()) return;
    leaving = true;
    document.documentElement.style.visibility = "hidden";
    authRevision++;
    cache = inflight = null;
    sessionStorage.removeItem(tokenKey);
    sessionStorage.removeItem(LS.unlocked);
    sessionStorage.removeItem("ta_app_lock_unlocked");
    window.location.replace("index.html");
  };
  window.addEventListener("storage", recheck);
  window.addEventListener("pageshow", recheck);
  return true;
}

export function signOut() {
  authRevision++;
  const temporary = isSharedDevice() || isDemo();
  // Ask the server to cancel this saved login everywhere (so a copy of the box
  // stops working too). Best effort: signing out here never waits on it.
  const cred = sealedCred();
  if (cred && studentNumber() && !isDemo()) {
    try {
      fetch(`${workerUrl()}/api/signout`, {
        method: "POST",
        keepalive: true,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: studentNumber(), cred }),
      }).catch(() => {});
    } catch { /* offline or no fetch: the device copy is still removed below */ }
  }
  sessionStorage.removeItem(`ta-session:${workerUrl()}:${studentNumber()}`);
  if (!temporary) {
    localStorage.removeItem(LS.protected);
    localStorage.removeItem("ta_app_lock"); // the app lock's passkey (app-lock.js)
    localStorage.removeItem(LS.num);
    localStorage.removeItem(LS.login);
    localStorage.removeItem(LS.pass);
    localStorage.removeItem(LS.cred);
  }
  sessionStorage.removeItem(LS.unlocked);
  sessionStorage.removeItem("ta_app_lock_unlocked");
  sessionStorage.removeItem(LS.pass);
  sessionStorage.removeItem(LS.num);
  sessionStorage.removeItem(LS.login);
  sessionStorage.removeItem(LS.cred);
  sessionStorage.removeItem(LS.demo);
  localStorage.removeItem(LS.demo);
  if (!temporary) localStorage.removeItem(LS.expired);
  localStorage.removeItem(LS.url);
  localStorage.removeItem("ta_api_key");
  // A shared computer: drop everything this tab kept (marks, settings, the flag).
  if (isSharedDevice()) sessionStorage.clear();
  cache = null;
  cacheAccount = null;
  inflight = null;
  cachedAt = savedCopyAt = null;
  window.location.replace(temporary && studentNumber() ? "index.html?password" : "index.html");
}

// ---- Grade history and recent updates -------------------------
export function getSnapshots() {
  return readHistory(isDemo() ? "demo" : workerUrl());
}
export function snapshotTerms(courses) {
  return Object.fromEntries(courses.map(c => [c.code, courseTerm(c)?.start]).filter(([, start]) => Number.isFinite(start)));
}
function saveSnapshot(courses, { checked = false } = {}) {
  try {
    const snap = {
      date: cachedAt || new Date().toISOString(),
      overall: overallAverage(courses),
      marks: Object.fromEntries(courses.map(c => [c.code, displayMark(c)])),
      kinds: Object.fromEntries(courses.map(c => [c.code, markKind(c)])),
      terms: snapshotTerms(courses),
      // Every course's assessments, so Recent updates can say *why* a mark moved.
      items: Object.fromEntries(courses.map(c => [c.code, courseItems(c)])),
    };
    const result = recordSnapshot(isDemo() ? "demo" : workerUrl(), snap);
    if (!isDemo() && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("ta:marks-checked", { detail: { ...result, checked } }));
    }
  } catch { /* Storage may be unavailable; marks should still load. */ }
}

/**
 * Recent changes (between the two latest snapshots), each with its reasons:
 *   { label, overall, from, to, reasons: [...], courses? }
 * A course is listed when its mark moved, or when its assessments changed
 * even though the mark didn't (a new test that matched your average).
 * reasons: what was added / removed / re-marked, and which way it pulled
 * (see history.js). The overall row lists the courses that moved it.
 */
export function getUpdates(codes, terms) {
  const snaps = getSnapshots();
  if (snaps.length < 2) return [];
  return updatesBetween(snaps[snaps.length - 2], snaps[snaps.length - 1], codes, terms);
}

/** Use the same courses for the gauge, the chart and the recent change. */
export function snapshotAverage(snapshot, codes, terms) {
  const values = [...codes].filter(code => inSnapshotTerm(snapshot, code, terms?.[code]))
    .map((code) => snapshot.marks?.[code]).filter(Number.isFinite);
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

export function updatesBetween(prev, cur, codes = null, terms = cur.terms) {
  if (codes || terms) {
    const included = codes || Object.keys(cur.marks || {});
    prev = { ...prev, overall: snapshotAverage(prev, included, terms) };
    cur = { ...cur, overall: snapshotAverage(cur, included, terms) };
  }
  const out = [];
  const changed = (a, b) => a != null && b != null && Math.abs(b - a) >= 0.05;
  const courseRows = [];
  for (const code of Object.keys(cur.marks || {})) {
    if (codes && !codes.has(code)) continue;
    if (!inSnapshotTerm(prev, code, terms?.[code]) || !inSnapshotTerm(cur, code, terms?.[code])) continue;
    const from = prev.marks?.[code], to = cur.marks[code];
    const diff = diffItems(prev.items?.[code], cur.items?.[code]);
    const reasons = (diff || []).map((r) => ({ ...r, pull: reasonPull(r, from) }));
    if (changed(from, to) || (reasons.length && from != null && to != null)) {
      courseRows.push({ label: code, overall: false, from, to, reasons, explained: diff != null });
    }
  }
  if (changed(prev.overall, cur.overall)) {
    const movers = courseRows.filter((r) => changed(r.from, r.to)).map((r) => ({ code: r.label, from: r.from, to: r.to }));
    out.push({ label: "Overall Average", overall: true, from: prev.overall, to: cur.overall, reasons: [], courses: movers });
  }
  return [...out, ...courseRows];
}

