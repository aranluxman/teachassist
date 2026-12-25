// Pages advanced-mode entry point. Deploy the sign-in service with the site so
// a frontend release cannot depend on an out-of-date standalone Worker.
import worker from './index.js';
import { readJson } from './request-json.js';
import { handleStore, withSavedMarks, storeConfigured, storeKeyKind, loadRow, readRow, savedCourses } from './store.js';
import { handleNotes } from './notes.js';
import { handleChat, chatConfigured } from './chat.js';
import { loginCounters, loginBlocked, recordLoginFailure } from './login-limit.js';
import { openCredentialBox, revokeLogin, loginRevoked } from './vault.js';
import { vaultKeys, sessionKeys, idKey } from './keys.js';
import { subjectFor, issueSession } from './session.js';
import { health } from './health.js';

/** A small JSON body read from a copy of the request; null if missing, over 8 KB or not JSON. */
async function peekJson(request) {
  try {
    return await readJson(request.clone(), 8192);
  } catch { return null; }
}
const studentNumberIn = (body) => {
  const username = typeof body?.username === 'string' ? body.username.trim() : '';
  return /^\d{1,20}$/.test(username) ? username : '';
};

/** The student number of a password sign-in (else ''). */
function passwordSignIn(body) {
  return typeof body?.password === 'string' && body.password ? studentNumberIn(body) : '';
}

/**
 * POST /api/signout { username, cred }: cancel that saved login everywhere.
 * Opening the box proves the caller holds it; its login id then goes on the
 * revoked list, so copies of the box stop working too. Always 204, so the
 * answer says nothing about whether a box was genuine.
 */
async function signOut(request, env) {
  const body = await peekJson(request);
  const username = studentNumberIn(body);
  if (username && typeof body.cred === 'string') {
    const opened = await openCredentialBox(vaultKeys(env), username, body.cred);
    if (opened?.loginId) await revokeLogin(env.CHAT_LIMITS, opened.loginId).catch(() => {});
  }
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * Open the saved login in { username, cred } without contacting TeachAssist:
 * { username, loginId }, or { response } with the error to send back.
 */
async function savedLogin(request, env) {
  const body = await peekJson(request);
  const username = studentNumberIn(body);
  if (!username || typeof body.cred !== 'string') return { response: json({ error: 'Sign in again.' }, 400) };
  const opened = await openCredentialBox(vaultKeys(env), username, body.cred);
  const revoked = opened ? await loginRevoked(env.CHAT_LIMITS, opened.loginId).catch(() => null) : true;
  if (revoked === null) return { response: json({ error: "Session checks are unavailable. Try again shortly." }, 503) };
  if (revoked) return { response: json({ error: 'Please sign in again.', code: 'TA_CRED_EXPIRED' }, 401) };
  return { username, loginId: opened.loginId };
}

/**
 * POST /api/session { username, cred }: a new one-hour session token for the
 * holder of a valid saved login. Ask AI and cloud saving need a token but not
 * TeachAssist, so they must keep working while TeachAssist is down. The saved
 * login is not renewed here, so its 90-day life still depends on real sign-ins.
 * `token` is '' for logins from before login ids; those renew by refreshing.
 */
async function renewSession(request, env) {
  const login = await savedLogin(request, env);
  if (login.response) return login.response;
  const token = login.loginId
    ? await issueSession(sessionKeys(env)[0], Date.now(), await subjectFor(idKey(env), login.username), login.loginId)
    : '';
  return json({ token });
}

/**
 * POST /api/saved-marks { username, cred }: the student's last recorded marks
 * from Supabase, so the app can show them in a second instead of waiting on a
 * TeachAssist sign-in. Only the holder of a valid saved login gets them; no
 * request is made to TeachAssist. { courses: [], savedAt: null } when none.
 */
async function savedMarks(request, env) {
  const login = await savedLogin(request, env);
  if (login.response) return login.response;
  if (!storeConfigured(env)) return json({ courses: [], savedAt: null });
  const row = await loadRow(env, await subjectFor(idKey(env), login.username));
  const courses = savedCourses(row?.marks);
  return json({ courses, savedAt: courses.length ? row.marks_at || row.updated_at || null : null });
}

function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}
// Google Search Console ownership file. Served here (not as a static asset)
// because Pages redirects any "*.html" URL to its extension-less form and
// Google wants the exact file with a 200. Keep this, or verification lapses.
const GOOGLE_SITE_VERIFICATION = 'googlecca61e9d43d944ee';
const VERIFICATION_PATHS = new Set([`/${GOOGLE_SITE_VERIFICATION}.html`, `/app/${GOOGLE_SITE_VERIFICATION}.html`]);

/**
 * On a custom domain Cloudflare swaps the body of any 502 or 504 for its own
 * "error code: 502" text, so students never saw our explanation. 503 passes
 * through untouched: same meaning ("try again later"), and the message arrives.
 */
function readable(response) {
  return response.status === 502 || response.status === 504
    ? new Response(response.body, { status: 503, headers: response.headers })
    : response;
}

export default {
  async fetch(request, env, ctx) {
    return new URL(request.url).pathname.startsWith('/api/')
      ? readable(await route(request, env, ctx))
      : route(request, env, ctx);
  },
};

async function route(request, env, ctx) {
  const url = new URL(request.url);
  if (VERIFICATION_PATHS.has(url.pathname)) {
    return new Response(`google-site-verification: ${GOOGLE_SITE_VERIFICATION}.html`, {
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  }
  if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) return json({ error: 'Origin not allowed.' }, 403);

  if (url.pathname === '/api/status' && request.method === 'GET') {
    // `setup` says only whether each setting is present — never values —
    // so a missing secret or binding is easy to spot after a deploy.
    return json({
      service: 'TeachAssist', studentSignIn: true, version: 1,
      setup: { API_KEY: !!env.API_KEY, CHAT_LIMITS: !!env.CHAT_LIMITS, SUPABASE_URL: !!(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL), SUPABASE_KEY: !!(env.SUPABASE_SERVICE_KEY || env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY), SUPABASE_KEY_TYPE: storeKeyKind(env), SESSION_SECRET: !!env.SESSION_SECRET, VAULT_SECRET: !!env.VAULT_SECRET, GEMINI_API_KEY: chatConfigured(env) },
      assistant: chatConfigured(env),
      cloudSave: storeConfigured(env),
    });
  }
  // Whether each part actually answers (see health.js and frontend/status.html).
  if (url.pathname === '/api/health' && !url.search) {
    if (request.method !== 'GET') return json({ error: 'Use GET.' }, 405);
    return json(await health(env, url.origin));
  }
  if (url.pathname === '/api/signout' && !url.search) {
    if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
    return signOut(request, env);
  }
  if (url.pathname === '/api/session' && !url.search) {
    if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
    return renewSession(request, env);
  }
  if (url.pathname === '/api/saved-marks' && !url.search) {
    if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);
    return savedMarks(request, env);
  }
  // Dreams + goals saved to Supabase (per student, token-authenticated).
  if (url.pathname === '/api/store' && !url.search) return handleStore(request, env);
  // Notes and notebooks (same lock as dreams; see supabase/notes.sql).
  if (url.pathname === '/api/notes' && !url.search) return handleNotes(request, env);
  // AI assistant (Gemini; see chat.js).
  if (url.pathname === '/api/chat' && !url.search) return handleChat(request, env);
  // The website exposes only student operations, never owner/cache/debug APIs.
  if (url.pathname !== '/api/marks' || url.search) {
    return json({ error: 'Not found.' }, 404);
  }
  if (request.method !== 'POST') return json({ error: 'Use POST.' }, 405);

  // Limit wrong-password attempts so the site can't be used to guess passwords.
  const signInBody = await peekJson(request);
  const student = passwordSignIn(signInBody);
  const address = request.headers.get('CF-Connecting-IP') || '';
  const counters = student ? await loginCounters(env, student, address) : [];
  const blocked = await loginBlocked(env.CHAT_LIMITS, counters).catch(() => null);
  if (blocked === null) return json({ error: "Sign-in checks are unavailable. Try again shortly." }, 503);
  if (blocked) {
    return json({ error: 'Too many wrong passwords. For your account\'s safety, wait an hour, then try again.', code: 'TA_TOO_MANY_ATTEMPTS' }, 429);
  }

  // Same-origin was validated above, including on Pages preview domains.
  // Remove that header before calling the standalone Worker's implementation,
  // whose browser CORS policy belongs to its separate public endpoint.
  const headers = new Headers(request.headers);
  headers.delete('Origin');
  headers.delete('x-api-key');
  // Start on the saved marks while TeachAssist answers. They are only sent
  // once it has accepted the password.
  const preload = student && storeConfigured(env)
    ? subjectFor(idKey(env), student).then(async (subject) => ({ subject, ...(await readRow(env, subject)) })).catch(() => null)
    : null;
  const internalRequest = new Request(request, { headers });
  const response = await worker.fetch(internalRequest, {
    API_KEY: env.API_KEY,
    SESSION_SECRET: env.SESSION_SECRET,
    VAULT_SECRET: env.VAULT_SECRET,
    // Signed-out logins (see /api/signout) live in the same KV namespace.
    REVOCATIONS: env.CHAT_LIMITS,
    // Deliberately omit owner credentials and the shared MARKS cache.
  }, ctx);
  const result = new Response(response.body, response);
  for (const name of [...result.headers.keys()]) {
    if (name.startsWith('access-control-')) result.headers.delete(name);
  }
  result.headers.set('Cache-Control', 'no-store');
  if (student && result.status === 401) {
    const counted = recordLoginFailure(env.CHAT_LIMITS, counters).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(counted); else await counted;
  }
  // Keep each student's last recorded marks in Supabase and fall back to them
  // when TeachAssist comes back empty.
  return url.pathname === '/api/marks' ? withSavedMarks(result, env, ctx, preload, signInBody?.quick === true) : result;
}
