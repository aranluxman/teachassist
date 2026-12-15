import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { workerUrl, resetSignInService, login } from '../frontend/js/ta-client.js';
import { WORKER_URL } from '../frontend/js/config.js';
const memoryStorage = () => {
  const data = new Map();
  return { getItem: k => data.get(k) ?? null, setItem: (k,v) => data.set(k,String(v)), removeItem: k => data.delete(k) };
};
beforeEach(() => {
  globalThis.localStorage = memoryStorage();
  globalThis.sessionStorage = memoryStorage();
});
test('sign-in always uses this site; saved custom servers and API keys are cleared', () => {
  localStorage.setItem('ta_worker_url', 'https://attacker.example');
  localStorage.setItem('ta_api_key', 'old-key');
  assert.equal(workerUrl(), WORKER_URL);
  assert.equal(localStorage.getItem('ta_worker_url'), null);
  assert.equal(localStorage.getItem('ta_api_key'), null);
  localStorage.setItem('ta_worker_url', 'https://custom.example');
  resetSignInService();
  assert.equal(localStorage.getItem('ta_worker_url'), null);
  assert.equal(workerUrl(), WORKER_URL);
});
test('old API-key gate, invalid passwords, and missing Pages backend have distinct errors', async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const [status, body, expected] of [
      [401, {error:'Unauthorized'}, /server is out of date/],
      [401, {error:'TeachAssist rejected your credentials'}, /TeachAssist rejected your credentials/],
      [404, {error:'Not found'}, /sign-in service is not available/],
      [200, null, /sign-in service is not available/],
    ]) {
      globalThis.fetch = async () => Response.json(body, {status});
      await assert.rejects(() => login('111','incorrect'), expected);
      assert.equal(localStorage.getItem('ta_password'), null, 'failed login stores no credentials');
    }
  } finally { globalThis.fetch = originalFetch; }
});
test('the phone keeps only a sealed credential and never silently reuses an old password', async () => {
  const { getCourses } = await import('../frontend/js/ta-client.js');
  const originalFetch = globalThis.fetch;
  const sent = [];
  const reply = (cred) => async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return Response.json([{ code: 'ENG2D1', currentMark: 90 }], { headers: cred ? { 'X-TeachAssist-Cred': cred } : {} });
  };
  try {
    globalThis.fetch = reply('v1.box.one');
    await login('111', 'secret-pw');
    assert.equal(localStorage.getItem('ta_password'), null, 'the password is not stored');
    assert.equal(localStorage.getItem('ta_cred'), 'v1.box.one');

    globalThis.fetch = reply('v1.box.two');
    await getCourses({ refresh: true });
    assert.deepEqual(sent.at(-1), { username: '111', cred: 'v1.box.one' }, 'refresh sends the box, not a password');
    assert.equal(localStorage.getItem('ta_cred'), 'v1.box.two', 'the fresh box replaces the old one');

    // The dashboard discards legacy plaintext passwords without sending them.
    const { clearLegacyPasswords, isLoggedIn } = await import('../frontend/js/ta-client.js');
    localStorage.removeItem('ta_cred');
    localStorage.setItem('ta_password', 'old-pw');
    sessionStorage.setItem('ta_password', 'old-tab-pw');
    assert.equal(isLoggedIn(), false);
    await assert.rejects(() => getCourses({ refresh: true }), /Not signed in/);
    clearLegacyPasswords();
    assert.equal(localStorage.getItem('ta_password'), null);
    assert.equal(sessionStorage.getItem('ta_password'), null);
    assert.equal(sent.length, 2);

    // A missing server secret must not turn a school password into browser storage.
    globalThis.fetch = reply('');
    await assert.rejects(() => login('111', 'tab-pw'), /saved securely/);
    assert.equal(localStorage.getItem('ta_password'), null);
    assert.equal(sessionStorage.getItem('ta_password'), null);
    assert.equal(isLoggedIn(), false);
    globalThis.fetch = reply('v1.box.four');
    await login('111', 'tab-pw');
    assert.equal(localStorage.getItem('ta_cred'), 'v1.box.four');

    // Sign Out asks the server to cancel the saved login, then clears the device.
    const calls = [];
    let left = '';
    globalThis.window = { location: { replace: (to) => { left = to; } }, dispatchEvent() {}, addEventListener() {} };
    globalThis.fetch = async (url, init) => { calls.push({ url, init }); return new Response(null, { status: 204 }); };
    const { signOut } = await import('../frontend/js/ta-client.js');
    const box = localStorage.getItem('ta_cred');
    signOut();
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/api\/signout$/);
    assert.deepEqual(JSON.parse(calls[0].init.body), { username: '111', cred: box });
    assert.equal(calls[0].init.keepalive, true, 'the request survives leaving the page');
    assert.equal(localStorage.getItem('ta_cred'), null, 'the device copy is removed');
    assert.equal(left, 'index.html');
    delete globalThis.window;
    localStorage.setItem('ta_student_number', '111');
    localStorage.setItem('ta_cred', box);

    // An expired or forged box signs the phone out.
    let redirected = '';
    globalThis.window = { location: { replace: (to) => { redirected = to; } }, dispatchEvent() {}, addEventListener() {} };
    globalThis.fetch = async () => Response.json({ error: 'Please sign in again.', code: 'TA_CRED_EXPIRED' }, { status: 401 });
    await assert.rejects(() => getCourses({ refresh: true }), /sign in again/);
    assert.equal(localStorage.getItem('ta_cred'), null, 'the dead box is removed');
    assert.equal(redirected, 'index.html');
  } finally {
    globalThis.fetch = originalFetch;
    delete globalThis.window;
  }
});

test('Delete my data sends DELETE and drops unsent saves first', async () => {
  const { deleteCloudData, cloudSave } = await import('../frontend/js/cloud-store.js');
  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push({ url, method: init?.method }); return Response.json({ deleted: true }); };
  try {
    localStorage.setItem('ta_student_number', '111');
    sessionStorage.getItem = () => 'session-token';
    cloudSave({ dreams: { career: 'x' } }); // queued, not yet sent
    assert.equal(await deleteCloudData(), true);
    await new Promise((r) => setTimeout(r, 900)); // past the save debounce
    assert.deepEqual(sent.map((c) => c.method), ['DELETE'], 'only the delete is sent; the queued save never fires');
    assert.match(sent[0].url, /\/api\/store$/);
    globalThis.fetch = async () => Response.json({ error: 'down' }, { status: 502 });
    assert.equal(await deleteCloudData(), false, 'a failed delete reports false');
  } finally { globalThis.fetch = originalFetch; }
});
test('a quick sign-in is a starting picture: shown at once, never live marks or history', async () => {
  const { getCourses, getSavedCourses, hasLiveCourses, getSnapshots, resetSignInService: reset } = await import('../frontend/js/ta-client.js');
  const originalFetch = globalThis.fetch;
  const sent = [];
  reset();
  try {
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      sent.push(body);
      return Response.json([{ code: 'ENG2D1', currentMark: 90, evaluations: body.quick ? [] : [{ name: 'Essay', percent: 90 }], ...(body.quick ? { evaluationsPending: true } : {}) }], { headers: { 'X-TeachAssist-Cred': 'v1.box' } });
    };
    await login('333', 'pw');
    assert.equal(sent[0].quick, true);
    assert.equal(hasLiveCourses(), false);
    assert.equal(getSnapshots().length, 0, 'missing assignments are not recorded as a change');
    assert.equal((await getSavedCourses()).courses[0].currentMark, 90, 'the app can draw it straight away');
    const [full] = await getCourses();
    assert.equal(sent[1].quick, undefined, 'the app then loads everything');
    assert.equal(full.evaluations[0].name, 'Essay');
    assert.equal(hasLiveCourses(), true);
    const [backup] = (await getSavedCourses()).courses;
    assert.equal(backup.evaluationsPending, undefined);
    assert.equal(backup.saved, true);
    assert.equal(backup.evaluationsSaved, true);
    assert.equal(full.saved, undefined, 'viewing a backup does not relabel the live object');
  } finally { globalThis.fetch = originalFetch; }
});

test('a failed storage write cannot pair a new login with the previous student', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const { isLoggedIn, sessionToken } = await import('../frontend/js/ta-client.js');
  globalThis.fetch = async () => Response.json([], { headers: {
    'X-TeachAssist-Cred': 'test-box', 'X-TeachAssist-Session': 'test-session',
  } });
  for (const field of ['ta_cred', 'ta_login_generation', 'ta_student_number', 'session']) {
    globalThis.sessionStorage = memoryStorage();
    globalThis.localStorage = memoryStorage();
    await login('111', 'fixture');
    const storage = field === 'session' ? sessionStorage : localStorage;
    const set = storage.setItem;
    storage.setItem = (k, v) => {
      if (k === field || (field === 'session' && k.endsWith(':222'))) throw new Error('quota exceeded');
      set(k, v);
    };
    await assert.rejects(() => login('222', 'fixture'), /browser storage/);
    assert.equal(isLoggedIn(), false);
    assert.equal(sessionToken(), '');
    for (const name of ['ta_student_number', 'ta_cred', 'ta_login_generation']) assert.equal(localStorage.getItem(name), null);
    for (const id of ['111', '222']) assert.equal(sessionStorage.getItem('ta-session:' + WORKER_URL + ':' + id), null);
  }
});

test('a malformed success response leaves readable marks and login intact', async t => {
  const { getCourses } = await import('../frontend/js/ta-client.js');
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => Response.json([{ code: 'ENG', currentMark: 86 }], { headers: { 'X-TeachAssist-Cred': 'fixture' } });
  await login('123', 'fixture');
  for (const body of [[null], [{}], [{ code: 'ENG', evaluations: [null] }]]) {
    globalThis.fetch = async () => Response.json(body);
    await assert.rejects(() => getCourses({ refresh: true }), /incomplete course data/);
    assert.equal((await getCourses())[0].currentMark, 86);
    assert.equal(localStorage.getItem('ta_cred'), 'fixture');
  }
});
