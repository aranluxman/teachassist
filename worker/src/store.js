// ============================================================================
// Student data in Supabase (dreams, goals, last-known marks).
// ----------------------------------------------------------------------------
// Only this Worker talks to Supabase, using the service_role key (a Pages
// secret, never sent to the browser). Rows are keyed by the same one-way
// student subject carried in their session token, so no student number is stored.
// The table has row-level security on and no public policies.
//   NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL)
//   NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (or SUPABASE_SERVICE_KEY)
// ============================================================================

import { readSessionWith } from './session.js';
import { sessionKeys } from './keys.js';

const MAX_MARKS_JSON = 300000;
const MAX_BODY = 60000;

const json = (body, status = 200, headers = {}) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

// The table itself is locked (RLS on, no policies); all access goes through
// two SECURITY DEFINER functions (ta_load / ta_save) that only accept a
// student's one-way subject id. Use the secret key: once
// supabase/lock-functions.sql has run, the publishable key can't call them.
const apiKey = (env) => env.SUPABASE_SERVICE_KEY || env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_PUBLISHABLE_KEY || '';

/**
 * Which kind of Supabase key cloud saving uses: "secret", "publishable" or
 * "none" — never the key itself. Once this reads "secret" on the live site,
 * the public roles can lose access to ta_load / ta_save (see supabase/).
 */
export function storeKeyKind(env) {
  const key = apiKey(env);
  if (!key) return 'none';
  if (key.startsWith('sb_secret_')) return 'secret';
  if (key.startsWith('sb_publishable_')) return 'publishable';
  // Legacy JWT keys carry their role in the (unsigned-readable) payload.
  try {
    const role = JSON.parse(atob(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).role;
    return role === 'service_role' ? 'secret' : 'publishable';
  } catch { return 'unknown'; }
}
const baseUrl = (env) => (env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
export const storeConfigured = (env) => !!(baseUrl(env) && apiKey(env) && env.API_KEY);

export async function rpc(env, name, args) {
  return fetch(`${baseUrl(env)}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: apiKey(env), Authorization: `Bearer ${apiKey(env)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(8000),
  });
}

/**
 * A student's saved row as { ok, row }. `ok: false` means it couldn't be read
 * (Supabase down), which is not the same as `row: null`, nothing saved yet:
 * after a failed read, nothing may be written over what could be there.
 */
export async function readRow(env, subject) {
  const failed = { ok: false, row: null };
  if (!storeConfigured(env) || !/^[a-f0-9]{16}$/.test(subject || '')) return failed;
  try {
    const res = await rpc(env, 'ta_load', { p_subject: subject });
    return res.ok ? { ok: true, row: (await res.json()) || null } : failed;
  } catch { return failed; }
}

/** The saved row for a student, for showing only: null also when Supabase is down. */
export const loadRow = async (env, subject) => (await readRow(env, subject)).row;

/** Save only the columns provided (dreams, goals, marks, marks_at). */
export async function saveRow(env, subject, columns) {
  if (!storeConfigured(env) || !/^[a-f0-9]{16}$/.test(subject || '')) return false;
  try {
    const res = await rpc(env, 'ta_save', {
      p_subject: subject, p_dreams: columns.dreams ?? null, p_goals: columns.goals ?? null,
      p_marks: columns.marks ?? null, p_marks_at: columns.marks_at ?? null,
    });
    return res.ok;
  } catch { return false; }
}

/** Delete a student's whole backup. True once nothing is left for them. */
export async function deleteRow(env, subject) {
  if (!storeConfigured(env) || !/^[a-f0-9]{16}$/.test(subject || '')) return false;
  try {
    const res = await rpc(env, 'ta_delete', { p_subject: subject });
    return res.ok;
  } catch { return false; }
}

// ---- marks snapshot --------------------------------------------------------
// TeachAssist shows 0% for a placeholder or nothing graded yet, never a real
// course average, so 0 counts as "no mark" and the last real mark is used.
const realMark = (n) => Number.isFinite(n) && n > 0;
export const hasMark = (c) => !!c && (realMark(c.currentMark) || realMark(c.midterm));

/** A course with any 0% (or junk) mark field set to null; other fields untouched. */
export function withoutZeroMarks(c) {
  if (!c || typeof c !== 'object') return c;
  const out = { ...c };
  for (const k of ['currentMark', 'midterm']) if (out[k] != null && !realMark(out[k])) out[k] = null;
  return out;
}

/**
 * Worth keeping: a real mark, or posted assessments (TeachAssist can list
 * marked work while hiding the course mark, and the app estimates it).
 */
const hasWork = (c) => Array.isArray(c?.evaluations) && c.evaluations.some((e) => Number.isFinite(e?.percent) && e.percent > 0);
export const hasData = (c) => hasMark(c) || hasWork(c);

/** Saved courses that still have a real mark or posted assessments, cleaned of old 0% values. */
export function savedCourses(saved) {
  return Array.isArray(saved) ? saved.map(withoutZeroMarks).filter(hasData) : [];
}

/**
 * Combine fresh TeachAssist data with the last saved snapshot so a student
 * never loses a mark: a course whose current mark is hidden (blank, a 0%, or
 * only a midterm) keeps its last current mark and assessments, a course
 * TeachAssist stopped listing stays with its last mark, and when
 * TeachAssist returns nothing at all the saved snapshot is returned.
 * `stale` says the whole answer is the saved copy (TeachAssist had no marks).
 */
export function mergeMarks(fresh, saved) {
  const now = Array.isArray(fresh) ? fresh.map(withoutZeroMarks) : [];
  const old = savedCourses(saved);
  if (!now.some(hasData)) return old.length ? { courses: old, stale: true } : { courses: now, stale: false };
  // One course falling back (a 0% or a blank) is flagged on that course only;
  // the rest are live, so the screen still reads "Updated just now".
  const courses = now.map((c) => {
    const before = old.find((o) => o.code === c.code);
    if (!before) return c;
    // Neither a report that failed to load (reportError) nor a teacher hiding
    // the course ("Please see teacher") may wipe the assignments we had. A live
    // current mark with no assignments is shown as it is.
    const live = realMark(c.currentMark);
    if ((c.reportError || c.evaluationsPending || !live) && !hasWork(c) && hasWork(before)) {
      c = { ...c, evaluations: before.evaluations, evaluationsSaved: true };
    }
    if (live) return c;
    // A midterm is a one-time mark: show it, but it never replaces the last
    // current mark.
    const midterm = c.midterm ?? before.midterm ?? null;
    if (realMark(before.currentMark)) return { ...c, saved: true, currentMark: before.currentMark, midterm };
    if (hasMark(c)) return c;
    // No current mark saved either: fresh assessments are the best we have.
    return { ...c, midterm, ...(hasWork(c) && !c.evaluationsSaved ? {} : { saved: true }) };
  });
  // Kept courses are flagged `saved` so the app can say the mark is from
  // TeachAssist's past, without marking the whole screen as a saved copy.
  const gone = old.filter((o) => !now.some((c) => c.code === o.code)).map((o) => ({ ...o, saved: true }));
  return { courses: [...courses, ...gone], stale: false };
}

/**
 * Called by the Pages entry after a successful student sign-in. Saves the
 * latest marks and, when TeachAssist came back empty, answers with the last
 * saved ones. Never throws: if Supabase is unavailable the original response
 * is returned unchanged. `preload` is that student's row already on its way:
 * a promise of { subject, ok, row }, used only if it is the signed-in student's.
 */
export async function withSavedMarks(response, env, ctx, preload = null) {
  try {
    if (!storeConfigured(env) || !response.ok) return response;
    const token = response.headers.get('X-TeachAssist-Session');
    const session = await readSessionWith(token, sessionKeys(env));
    if (!session?.subject) return response;
    const fresh = await response.clone().json();
    if (!Array.isArray(fresh)) return response;
    const early = await preload;
    const { ok, row } = early?.subject === session.subject ? early : await readRow(env, session.subject);
    const { courses, stale } = mergeMarks(fresh, row?.marks);
    // A quick sign-in has no assignments yet: never a copy worth saving.
    const partial = fresh.some((c) => c?.evaluationsPending);
    // Couldn't read the saved marks: saving now could wipe marks TeachAssist no
    // longer shows. The next sign-in that can read them saves instead.
    if (ok && !partial && fresh.some(hasData) && JSON.stringify(courses).length <= MAX_MARKS_JSON) {
      ctx?.waitUntil?.(saveRow(env, session.subject, { marks: courses, marks_at: new Date().toISOString() }));
    }
    if (!stale && JSON.stringify(courses) === JSON.stringify(fresh)) return response;
    const headers = new Headers(response.headers);
    if (stale) headers.set('X-TeachAssist-Saved-At', row?.marks_at || row?.updated_at || '');
    return new Response(JSON.stringify(courses), { status: 200, headers });
  } catch { return response; }
}

// ---- dreams + goals API ----------------------------------------------------
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v, lo, hi, fallback) => (Number.isFinite(v) && v >= lo && v <= hi ? Math.round(v * 10) / 10 : fallback);

export function cleanDreams(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  const goals = {};
  for (const [code, value] of Object.entries(d.goals && typeof d.goals === 'object' ? d.goals : {}).slice(0, 40)) {
    const n = num(Number(value), 0, 100, null);
    if (n != null && /^[\w.-]{1,24}$/.test(code)) goals[code] = n;
  }
  return {
    name: str(d.name, 50), career: str(d.career, 120), school: str(d.school, 120), motivation: str(d.motivation, 240),
    target: num(Number(d.target), 0, 100, 90), goals,
    dreamDone: d.dreamDone === true, gradesDone: d.gradesDone === true,
    updatedAt: Number.isFinite(d.updatedAt) ? d.updatedAt : Date.now(),
    goalsAt: Number.isFinite(d.goalsAt) ? d.goalsAt : 0,
  };
}

export function cleanGoals(list) {
  if (!Array.isArray(list)) return null;
  return list.slice(0, 50).map((g) => ({
    id: str(g?.id, 40) || crypto.randomUUID(),
    type: g?.type === 'school' ? 'school' : 'personal',
    title: str(g?.title, 120), date: /^\d{4}-\d{2}-\d{2}$/.test(g?.date || '') ? g.date : '',
    details: str(g?.details, 400), done: g?.done === true,
  })).filter((g) => g.title);
}

/** Parse a JSON body, stopping as soon as it passes MAX_BODY bytes. */
export async function readJson(request, limit = MAX_BODY) {
  const tooLarge = () => Object.assign(new Error('too large'), { status: 413 });
  if (Number(request.headers.get('content-length')) > limit) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) throw new Error('empty');
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { await reader.cancel(); throw tooLarge(); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
  return JSON.parse(new TextDecoder().decode(bytes));
}

/**
 * GET /api/store → saved dreams + goals. PUT /api/store → save them.
 * DELETE /api/store → delete the signed-in student's whole backup.
 */
export async function handleStore(request, env) {
  if (!storeConfigured(env)) return json({ error: 'Cloud saving is not set up on this site yet.', configured: false }, 503);
  const token = request.headers.get('Authorization')?.replace(/^Bearer /, '');
  const session = await readSessionWith(token, sessionKeys(env));
  if (!session?.subject) return json({ error: 'Your session expired. Refresh your courses, then retry.' }, 401);

  if (request.method === 'GET') {
    const { ok, row } = await readRow(env, session.subject);
    // An empty answer would let a device upload older dreams over newer ones.
    if (!ok) return json({ error: 'Could not reach your cloud backup right now.' }, 502);
    return json({ dreams: row?.dreams && Object.keys(row.dreams).length ? row.dreams : null, goals: row?.goals ?? null, updatedAt: row?.updated_at || null });
  }
  if (request.method === 'DELETE') {
    return await deleteRow(env, session.subject)
      ? json({ deleted: true })
      : json({ error: 'Could not delete your data right now. Try again, or email info@intelligentautomations.ca.' }, 502);
  }
  if (request.method !== 'PUT') return json({ error: 'Use GET, PUT or DELETE.' }, 405);

  let body;
  try { body = await readJson(request); }
  catch (err) { return json({ error: err.status === 413 ? 'That is too much data.' : 'Invalid data.' }, err.status || 400); }
  const columns = {};
  if ('dreams' in body) { const d = cleanDreams(body.dreams); if (!d) return json({ error: 'Invalid dreams.' }, 400); columns.dreams = d; }
  if ('goals' in body) { const g = cleanGoals(body.goals); if (!g) return json({ error: 'Invalid goals.' }, 400); columns.goals = g; }
  if (!Object.keys(columns).length) return json({ error: 'Nothing to save.' }, 400);
  const ok = await saveRow(env, session.subject, columns);
  return ok ? json({ saved: true }) : json({ error: 'Could not save to the cloud right now.' }, 502);
}
