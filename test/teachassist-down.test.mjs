// Screens and Ask AI must not wait on TeachAssist when it is slow or down.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WORKER_URL } from '../frontend/js/config.js';
import { readyCourses, renewSession, resetSignInService } from '../frontend/js/ta-client.js';
import { writeStudentData } from '../frontend/js/student-store.js';
import { startProgress, TA_DOWN } from '../frontend/js/sign-in-progress.js';
import { PARTS } from '../frontend/js/status.js';

const originalFetch = globalThis.fetch;
const memory = () => {
  const data = new Map();
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k) };
};
let generation = 0;
beforeEach(() => {
  globalThis.localStorage = memory();
  globalThis.sessionStorage = memory();
  resetSignInService();
  localStorage.setItem('ta_student_number', '111');
  localStorage.setItem('ta_login_generation', ++generation);
  localStorage.setItem('ta_cred', 'v1.box');
});
afterEach(() => { globalThis.fetch = originalFetch; });
const path = (url) => new URL(url, 'https://x').pathname;
const mark = (currentMark) => [{ code: 'ENG2D1', currentMark }];

test('a screen gets the saved marks at once, then the live ones', { timeout: 3000 }, async () => {
  writeStudentData('last-marks', { at: '2026-12-01T00:00:00Z', courses: mark(80) });
  const reply = Promise.withResolvers();
  globalThis.fetch = () => reply.promise;
  const live = Promise.withResolvers();
  const [first] = await readyCourses(live.resolve);
  assert.equal(first.currentMark, 80);
  assert.equal(first.saved, true, 'labelled as saved, not live');
  reply.resolve(Response.json(mark(91)));
  assert.equal((await live.promise)[0].currentMark, 91);
  assert.equal((await readyCourses())[0].currentMark, 91, 'live marks win from then on');
});

test('with nothing saved, a screen still gets live marks or the real error', async () => {
  globalThis.fetch = async (url) => (path(url) === '/api/marks' ? Response.json(mark(91)) : Response.json({ courses: [] }));
  assert.equal((await readyCourses())[0].currentMark, 91);
  resetSignInService();
  writeStudentData('last-marks', null);
  globalThis.fetch = async (url) => (path(url) === '/api/marks'
    ? Response.json({ error: 'TeachAssist is down', code: 'TA_TIMEOUT' }, { status: 503 }) : Response.json({ courses: [] }));
  await assert.rejects(() => readyCourses(), /TeachAssist is down/);
});

test('renewing a session does not sign in to TeachAssist, unless it has to', async () => {
  let calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(path(url));
    assert.deepEqual(JSON.parse(init.body), { username: '111', cred: 'v1.box' });
    return Response.json({ token: 'fresh' });
  };
  assert.equal(await renewSession(), 'fresh');
  assert.deepEqual(calls, ['/api/session']);
  assert.equal(sessionStorage.getItem(`ta-session:${WORKER_URL}:111`), 'fresh');

  calls = [];
  globalThis.fetch = async (url) => {
    calls.push(path(url));
    return path(url) === '/api/session' ? Response.json({ token: '' }) : Response.json(mark(91), { headers: { 'X-TeachAssist-Session': 'full' } });
  };
  assert.equal(await renewSession(), 'full', 'an older saved login still renews the old way');
  assert.deepEqual(calls, ['/api/session', '/api/marks']);
});

test('a token that arrives after switching students is dropped', async () => {
  globalThis.fetch = async () => {
    localStorage.setItem('ta_student_number', '222');
    return Response.json({ token: 'for-111' });
  };
  assert.equal(await renewSession(), '');
  assert.equal(sessionStorage.getItem(`ta-session:${WORKER_URL}:222`), null);
});

test('a waiting student is told when TeachAssist is down', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const slow = { textContent: '' };
  const box = { querySelectorAll: () => [], querySelector: () => slow, classList: { add() {}, remove() {} } };
  let asked = 0;
  const progress = startProgress(box, async () => { asked++; return true; });
  t.mock.timers.tick(3000);
  assert.equal(asked, 0, 'a normal sign-in asks nothing extra');
  t.mock.timers.tick(3000);
  await Promise.resolve();
  assert.equal(asked, 1);
  assert.equal(slow.textContent, TA_DOWN);
  t.mock.timers.tick(20000);
  assert.equal(slow.textContent, TA_DOWN);
  progress.stop();
  assert.equal(slow.textContent, '');
});

test('the status page explains every answer the health check can give', () => {
  const source = readFileSync(new URL('../worker/src/health.js', import.meta.url), 'utf8');
  for (const [part, fn] of [['teachassist', 'teachassist'], ['assistant', 'assistant'], ['backup', 'backup'], ['limits', 'limits']]) {
    const body = source.slice(source.indexOf(`async function ${fn}(`)).split('\n}\n')[0].replace("redirect: 'manual'", '');
    const codes = new Set([...body.matchAll(/(?:return|result =|\?|:)\s*'([a-z-]+)'/g)].map((m) => m[1]).filter((c) => c !== 'ok'));
    assert.ok(codes.size, part);
    const { states } = PARTS.find((p) => p.id === part);
    for (const code of codes) assert.ok(states[code]?.[2]?.length, `${part}: ${code} has steps`);
  }
});
