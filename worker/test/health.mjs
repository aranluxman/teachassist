// The website keeps working, and explains itself, while TeachAssist is down.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import { readSession } from '../src/session.js';

const script = await readFile(new URL('../../frontend/_worker.js', import.meta.url), 'utf8');
const base = 'https://teachassist.pages.dev';
const GEMINI = 'generativelanguage.googleapis.com';
// What each upstream does; the tests change these.
const state = { ta: 'up', gemini: {}, calls: [] };
const answer = (text, extra = {}) => ({ candidates: [{ content: { parts: text ? [{ text }] : [] }, ...extra }] });

const upstream = async (request) => {
  const url = new URL(request.url);
  if (url.hostname === GEMINI) {
    const model = url.pathname.split('/').at(-1).split(':')[0];
    state.calls.push(`${request.method} ${model}`);
    const [status, body] = state.gemini[model] || [200, answer(`from ${model}`)];
    return Response.json(body, { status });
  }
  if (state.ta === 'down') return new Response('gateway', { status: 500 });
  if (url.pathname === '/yrdsb/index.php') {
    if (request.method === 'GET') return new Response('<form><input name="username"><input type="password" name="password"></form>');
    const username = new URLSearchParams(await request.text()).get('username');
    return new Response('', { status: 302, headers: { 'set-cookie': 'session_token=x; Path=/', location: `https://ta.yrdsb.ca/live/students/listReports.php?student_id=${username}` } });
  }
  return new Response('<table><tr><td>ENG4U-01</td><td>current mark = 90%</td></tr></table>');
};
const site = (bindings = {}) => new Miniflare({ modules: true, script, compatibilityDate: '2025-09-01', kvNamespaces: ['CHAT_LIMITS'],
  bindings: { API_KEY: 'k1', SESSION_SECRET: 's1', GEMINI_API_KEY: 'test', ...bindings }, serviceBindings: { ASSETS: () => new Response('') }, outboundService: upstream });
const post = (mf, path, body, headers = {}) => mf.dispatchFetch(base + path, { method: 'POST', headers: { Origin: base, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

const mf = site();
try {
  const signedIn = await post(mf, '/api/marks', { username: '111', password: 'pw' });
  assert.equal(signedIn.status, 200);
  const cred = signedIn.headers.get('x-teachassist-cred');
  await signedIn.arrayBuffer();
  const loginId = (await readSession(signedIn.headers.get('x-teachassist-session'), 's1')).loginId;

  state.ta = 'down';
  // Never 502/504: Cloudflare replaces those bodies on the custom domain.
  const failed = await post(mf, '/api/marks', { username: '111', password: 'pw' });
  assert.equal(failed.status, 503);
  assert.equal((await failed.json()).code, 'TA_UPSTREAM_UNAVAILABLE', 'the reason reaches the student');

  // A session can be renewed from the saved login while TeachAssist is down.
  const renewed = await post(mf, '/api/session', { username: '111', cred });
  assert.equal(renewed.status, 200);
  assert.equal(renewed.headers.get('x-teachassist-cred'), null, 'the saved login itself is not extended');
  const { token } = await renewed.json();
  assert.equal((await readSession(token, 's1')).loginId, loginId, 'same login, so signing out still cancels it');
  for (const body of [{ username: '222', cred }, { username: '111', cred: 'v1.forged.box' }]) {
    assert.equal((await post(mf, '/api/session', body)).status, 401, 'only the genuine holder gets a token');
  }
  assert.equal((await post(mf, '/api/session', { username: '111' })).status, 400);
  assert.equal((await mf.dispatchFetch(`${base}/api/session`)).status, 405);
  assert.equal((await post(mf, '/api/session', { username: '111', cred }, { Origin: 'https://evil.example' })).status, 403);

  // …and Ask AI answers with it.
  const ask = async () => {
    state.calls = [];
    const res = await post(mf, '/api/chat', { messages: [{ role: 'user', text: 'What is a mole?' }] }, { Authorization: `Bearer ${token}` });
    return { status: res.status, ...(await res.json()) };
  };
  const [lite, flash] = ['gemini-3.5-flash-lite', 'gemini-3.8-flash'];
  assert.equal((await ask()).reply, `from ${lite}`);
  for (const status of [404, 429, 500, 503]) {
    state.gemini = { [lite]: [status, { error: { message: 'x' } }] };
    assert.equal((await ask()).reply, `from ${flash}`, `the other model answers after a ${status}`);
  }
  state.gemini = { [lite]: [429, {}], [flash]: [404, {}] };
  assert.match((await ask()).error, /free plan limit/, 'a missing second model does not hide the quota problem');
  state.gemini = { [lite]: [400, { error: { message: 'API key not valid. Please pass a valid API key.' } }] };
  let reply = await ask();
  assert.equal(reply.status, 503);
  assert.match(reply.error, /GEMINI_API_KEY/);
  assert.deepEqual(state.calls, [`POST ${lite}`], 'a bad key is not tried twice');
  state.gemini = { [lite]: [200, answer('', { finishReason: 'MAX_TOKENS' })] };
  assert.match((await ask()).error, /too long/);

  // Signing out ends it.
  await post(mf, '/api/signout', { username: '111', cred });
  assert.equal((await post(mf, '/api/session', { username: '111', cred })).status, 401);
  assert.equal((await ask()).status, 401);
} finally { await mf.dispose(); }

// ---- /api/health: one named answer per part, no secrets, no Gemini questions.
async function checks(bindings) {
  const one = site(bindings);
  state.calls = [];
  try {
    const res = await one.dispatchFetch(`${base}/api/health`);
    assert.equal(res.status, 200);
    const text = await res.text();
    assert.ok(!/test|k1|s1/.test(text.replace(/"checkedAt":"[^"]+"/, '')), 'no setting values in the answer');
    const calls = state.calls.length;
    assert.ok(state.calls.every((c) => c.startsWith('GET ')), 'looks models up, never asks one a question');
    await (await one.dispatchFetch(`${base}/api/health`)).text();
    assert.equal(state.calls.length, calls, 'a second visitor reuses the result');
    assert.equal((await post(one, '/api/health', {})).status, 405);
    return JSON.parse(text).checks;
  } finally { await one.dispose(); }
}
state.ta = 'up'; state.gemini = {};
assert.deepEqual(await checks(), { teachassist: 'ok', assistant: 'ok', backup: 'not-set-up', limits: 'ok' });
state.ta = 'down';
state.gemini = { 'gemini-3.5-flash-lite': [400, { error: { message: 'API key not valid.' } }] };
assert.deepEqual(await checks(), { teachassist: 'down', assistant: 'bad-key', backup: 'not-set-up', limits: 'ok' });
state.gemini = { 'gemini-3.5-flash-lite': [404, {}], 'gemini-3.8-flash': [404, {}] };
assert.equal((await checks()).assistant, 'no-model');
assert.equal((await checks({ GEMINI_API_KEY: '' })).assistant, 'not-set-up');

console.log('TeachAssist down: readable errors, session renewal, Ask AI and model fallback, and the health check passed.');
