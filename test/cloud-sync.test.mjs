import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { WORKER_URL } from "../frontend/js/config.js";
import { request, syncFromCloud, cloudSave, deleteCloudData } from "../frontend/js/cloud-store.js";
import { loginScope } from "../frontend/js/ta-client.js";
import { preferences, savePreferences } from "../frontend/js/personalization.js";

const originalFetch = globalThis.fetch;
const memory = () => {
  const data = new Map();
  return {
    getItem: k => data.get(k) ?? null,
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: k => data.delete(k),
  };
};

let generation = 0;
function signIn(number) {
  localStorage.setItem("ta_student_number", number);
  localStorage.setItem("ta_login_generation", ++generation);
  localStorage.setItem("ta_cred", "fixture");
  sessionStorage.setItem("ta-session:" + WORKER_URL + ":" + number, "test-" + generation);
}
beforeEach(() => {
  globalThis.localStorage = memory();
  globalThis.sessionStorage = memory();
  globalThis.document = { documentElement: { dataset: {}, style: { setProperty() {} } } };
  signIn("111");
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  delete globalThis.document;
  delete globalThis.localStorage;
  delete globalThis.sessionStorage;
});

test("a late response cannot populate another student's preferences or send a later batch", async () => {
  const initial = loginScope();
  const reply = Promise.withResolvers();
  let calls = 0;
  globalThis.fetch = async () => { calls++; return reply.promise; };
  const load = syncFromCloud();
  signIn("222");
  reply.resolve(Response.json({ dreams: { name: "Fixture", updatedAt: 50 } }));
  assert.equal(await load, false);
  assert.equal(preferences().name, "");
  assert.equal(await request("PUT", { notes: [] }, "/api/notes", initial), null);
  assert.equal(calls, 1);
});

test("reauthentication after an expired token cannot send the old save as a new login", async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(new URL(url).pathname);
    // A fresh sign-in for the same number still ends the previous session.
    signIn("111");
    return Response.json({}, { status: 401 });
  };
  assert.equal(await request("PUT", { goals: [] }), null);
  assert.deepEqual(calls, ["/api/store"]);
});

test("a failed pull can retry and one successful merge only redraws once", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    if (++calls === 1) return Response.json({}, { status: 503 });
    return Response.json({ dreams: { career: "Test", updatedAt: 30, goalsAt: 20 }, goals: [{ title: "Read" }] });
  };
  assert.equal(await syncFromCloud(), false);
  assert.equal(await syncFromCloud(), true);
  assert.equal(preferences().career, "Test");
  assert.equal(preferences().goalsList[0].title, "Read");
  assert.equal(await syncFromCloud(), false);
  assert.equal(calls, 2);
});

test("equal dream timestamps do not hide a newer goal list", async () => {
  savePreferences({ career: "Writing", updatedAt: 20, goalsAt: 10 });
  globalThis.fetch = async () => Response.json({ dreams: { career: "Reading", updatedAt: 20, goalsAt: 15 }, goals: [{ title: "Study" }] });
  assert.equal(await syncFromCloud(), true);
  assert.equal(preferences().career, "Writing");
  assert.equal(preferences().goalsList[0].title, "Study");
});

test("a queued save is never sent under the next login", async () => {
  const sent = [];
  globalThis.fetch = async (_, init) => { sent.push(init.method); return Response.json({ saved: true }); };
  cloudSave({ goals: [{ title: "First account" }] });
  signIn("222");
  await new Promise(resolve => setTimeout(resolve, 800));
  assert.deepEqual(sent, []);
});

test("deletion drains the current write and cancels later notes and goals saves", async () => {
  const sent = [];
  const started = Promise.withResolvers(), response = Promise.withResolvers();
  globalThis.fetch = async (_, init) => {
    sent.push(init.method);
    if (init.method === "PUT") { started.resolve(); return response.promise; }
    return Response.json({ deleted: true });
  };
  const first = request("PUT", { notes: [] }, "/api/notes");
  await started.promise;
  const later = request("PUT", { goals: [] });
  const remove = deleteCloudData();
  assert.deepEqual(sent, ["PUT"]);
  response.resolve(Response.json({ saved: true }));
  assert.equal(await first, null);
  assert.equal(await later, null);
  assert.equal(await remove, true);
  assert.equal(await request("PUT", { notes: [] }, "/api/notes"), null);
  assert.deepEqual(sent, ["PUT", "DELETE"]);
});

test("deleting with an expired session performs a read-only quick refresh", async () => {
  const methods = [];
  globalThis.fetch = async (url, init) => {
    methods.push(init.method);
    if (methods.length === 1) return Response.json({}, { status: 401 });
    if (init.method === "POST") {
      assert.equal(JSON.parse(init.body).quick, true);
      return Response.json([], { headers: { "X-TeachAssist-Session": "refreshed" } });
    }
    assert.equal(init.headers.Authorization, "Bearer refreshed");
    return Response.json({ deleted: true });
  };
  assert.equal(await deleteCloudData(), true);
  assert.deepEqual(methods, ["DELETE", "POST", "DELETE"]);
});

test("a new browser waits for saved notebooks and redraws even if only folders changed", async () => {
  const { ensureNotebooks, readNotes, syncNotes, mergeRemote } = await import("../frontend/js/notes-store.js");
  ensureNotebooks([{ code: "ENG", title: "English" }]);
  const initial = readNotes();
  assert.equal(initial.notebooksDirty, false);
  assert.equal(initial.notebooksAt, null);
  const remote = { notebooksAt: "2025-11-01T00:00:00Z", notebooks: [{ id: "review", name: "Review" }], notes: [] };
  globalThis.fetch = async () => Response.json(remote);
  assert.equal(await syncNotes(), true);
  assert.deepEqual(readNotes().notebooks, remote.notebooks);
  assert.equal(readNotes().notebooksDirty, false);
  assert.equal(await syncNotes(), false);
  assert.equal(mergeRemote(initial, { notebooks: null, notes: [] }).notebooksDirty, true);
});

test("oversized notes stay on the device without blocking the other backups", { timeout: 5000 }, async (t) => {
  const { saveNote, readNotes, queueSync } = await import("../frontend/js/notes-store.js");
  saveNote({ id: "too-many-characters", body: "x".repeat(200001) });
  saveNote({ id: "too-many-bytes", body: "文".repeat(180000) });
  saveNote({ id: "ordinary", body: "Class notes" });
  const writes = [];
  globalThis.fetch = async (_, init) => {
    writes.push(JSON.parse(init.body));
    return Response.json({ saved: true });
  };
  t.after(() => { delete globalThis.window; });
  const saved = new Promise(resolve => {
    globalThis.window = { dispatchEvent: e => { if (e.detail.state === "saved") resolve(); } };
  });
  queueSync(0);
  await saved;
  assert.deepEqual(writes.flatMap(w => w.notes.map(n => n.id)), ["ordinary"]);
  assert.deepEqual(readNotes().dirty, ["too-many-characters", "too-many-bytes"]);
});
