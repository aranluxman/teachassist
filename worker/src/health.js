// GET /api/health: which part of the service is working right now.
// ----------------------------------------------------------------------------
// /api/status says whether each setting EXISTS. This checks whether each part
// ANSWERS, so "the site is broken" becomes "this one part is broken":
//   teachassist  the school board's server (ta.yrdsb.ca), its public sign-in page
//   assistant    Gemini accepts the key and still offers a model we use
//   backup       Supabase answers a read
//   limits       the CHAT_LIMITS KV store answers a read (sign-in needs it)
// It is public, so it sends no student data, spends no Gemini quota (it looks
// up a model, it never asks a question), returns only fixed codes, and reuses
// one result for a minute however many people ask.
// ============================================================================
import { modelsFor } from './chat.js';
import { readRow, storeConfigured } from './store.js';

const CHECK_MS = 7000;
const REUSE_MS = 60000;
const LOGIN_PAGE = 'https://ta.yrdsb.ca/yrdsb/index.php';

const isTimeout = (err) => err?.name === 'TimeoutError' || err?.name === 'AbortError';

async function teachassist() {
  try {
    const res = await fetch(LOGIN_PAGE, { redirect: 'manual', signal: AbortSignal.timeout(CHECK_MS) });
    await res.body?.cancel();
    if (res.status === 401 || res.status === 403 || res.status === 429) return 'blocked';
    return res.status < 400 ? 'ok' : 'down';
  } catch (err) { return isTimeout(err) ? 'timeout' : 'down'; }
}

async function assistant(env) {
  if (!env.GEMINI_API_KEY) return 'not-set-up';
  let result = 'no-model';
  for (const model of modelsFor(env)) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}`, {
        headers: { 'x-goog-api-key': env.GEMINI_API_KEY }, signal: AbortSignal.timeout(CHECK_MS / 2),
      });
      if (res.ok) { await res.body?.cancel(); return 'ok'; }
      const message = (await res.json().catch(() => null))?.error?.message || '';
      if (/location|region|country/i.test(message)) return 'region';
      if (res.status === 401 || res.status === 403 || /api key/i.test(message)) return 'bad-key';
      if (res.status === 429) result = 'quota';
      else if (res.status !== 404) result = 'down';
    } catch (err) { result = isTimeout(err) ? 'timeout' : 'down'; }
  }
  return result;
}

async function backup(env) {
  if (!storeConfigured(env)) return 'not-set-up';
  // An id no student can have been given on purpose; only "did it answer" matters.
  return (await readRow(env, '0000000000000000')).ok ? 'ok' : 'down';
}

async function limits(env) {
  if (!env.CHAT_LIMITS) return 'not-set-up';
  try { await env.CHAT_LIMITS.get('health'); return 'ok'; } catch { return 'down'; }
}

// The last finished result. Never keep the promise itself: a Worker may not
// wait on work that belongs to another visitor's request.
let last = null; // { at, result }

export async function health(env, origin, now = Date.now()) {
  if (last && now - last.at < REUSE_MS) return last.result;
  // Shared between server instances too, where the Cache API is available.
  const cache = globalThis.caches?.default;
  const key = `${origin}/api/health`;
  const kept = await cache?.match(key).then((r) => r?.json()).catch(() => null);
  if (kept?.checks) return kept;
  const [ta, ai, store, kv] = await Promise.all([teachassist(), assistant(env), backup(env), limits(env)]);
  const result = {
    checkedAt: new Date(now).toISOString(),
    checks: { teachassist: ta, assistant: ai, backup: store, limits: kv },
  };
  last = { at: now, result };
  await cache?.put(key, Response.json(result, { headers: { 'Cache-Control': 'public, max-age=60' } })).catch(() => {});
  return result;
}
