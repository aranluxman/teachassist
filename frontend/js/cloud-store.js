// ============================================================================
// Cloud saving for dreams and goals (Supabase, through this site's own backend)
// ----------------------------------------------------------------------------
// Everything is saved on this device first (personalization.js), then copied
// to the student's account in the background so it survives a new phone, a
// cleared browser or a new login. The backend identifies the student by their
// signed session; the browser never talks to Supabase directly.
// Demo mode and servers without cloud saving stay device-only, silently.
// ============================================================================

import { requestSignal } from "./request-signal.js";
import { sessionToken, deletionToken, getCourses, workerUrl, loginScope } from "./ta-client.js";
import { preferences, savePreferences } from "./personalization.js";

const emit = (state) => typeof window !== "undefined" && window.dispatchEvent(new CustomEvent("ta:cloud", { detail: { state } }));

// Keep the initiating login across refresh, response parsing and retries.
let deleting = "";
let writes = Promise.resolve();
const current = (account) => !!account && account !== "demo" && account === loginScope();
export function canSync(account) {
  return current(account) && deleting !== account;
}

async function send(method, body, path, account) {
  const active = () => method === "DELETE" ? current(account) : canSync(account);
  for (let attempt = 0; attempt < 2 && active(); attempt++) {
    let token = sessionToken();
    if (!token || attempt) {
      if (method === "DELETE") {
        token = await deletionToken().catch(() => "");
      } else {
        await getCourses({ refresh: true }).catch(() => {});
        token = sessionToken();
      }
      if (!active()) return null;
    }
    if (!token) return null;
    try {
      const res = await fetch(`${workerUrl()}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        signal: requestSignal(15000),
      });
      if (!active()) return null;
      if (res.status === 401 && attempt === 0) continue;
      if (!res.ok) return null;
      const result = await res.json();
      return active() ? result : null;
    } catch { return null; }
  }
  return null;
}

/** Serialize writes so a slower, older save cannot arrive after a new one. */
export function request(method, body, path = "/api/store", account = loginScope()) {
  if (!canSync(account)) return Promise.resolve(null);
  if (method !== "PUT") return send(method, body, path, account);
  const task = writes.then(() => send(method, body, path, account));
  writes = task.catch(() => null);
  return writes;
}

/** The dreams object sent to the cloud (and read back from it). */
export function dreamsPayload(p = preferences()) {
  return {
    name: p.name, career: p.career, school: p.school, motivation: p.motivation, target: p.target,
    goals: p.goals, dreamDone: !!p.dreamDone, gradesDone: !!p.gradesDone,
    updatedAt: p.updatedAt || Date.now(), goalsAt: p.goalsAt || 0,
  };
}

let pending = null;
let timer = null;
let saving = false;
async function flush() {
  if (saving || !pending) return;
  const { account, body } = pending;
  pending = null;
  if (!canSync(account)) return;
  saving = true;
  const result = await request("PUT", body, "/api/store", account);
  saving = false;
  if (canSync(account)) {
    if (!result?.saved) {
      pending = { account, body: { ...body, ...pending?.body } };
      emit("offline");
      clearTimeout(timer);
      timer = setTimeout(flush, 30000);
      return;
    }
    if (!pending) emit("saved");
  }
  if (pending) void flush();
}

/** Stop queued saves and drain any write already in flight before deleting. */
export async function deleteCloudData() {
  const account = loginScope();
  if (!current(account)) return false;
  deleting = account;
  clearTimeout(timer);
  const unsent = pending;
  pending = null;
  await writes;
  const result = await send("DELETE", null, "/api/store", account);
  if (result?.deleted === true) return true;
  if (deleting === account) deleting = "";
  if (canSync(account) && unsent?.account === account) cloudSave(unsent.body);
  return false;
}

/** Queue a save for the current login only. */
export function cloudSave(patch) {
  const account = loginScope();
  if (!canSync(account)) return;
  if (pending?.account !== account) pending = { account, body: {} };
  Object.assign(pending.body, patch);
  emit("saving");
  clearTimeout(timer);
  timer = setTimeout(flush, 700);
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flush);
  window.addEventListener("online", flush);
}

/** Save dreams fields (device + cloud). */
export function saveDreams(patch) {
  const p = savePreferences({ ...patch, updatedAt: Date.now() });
  cloudSave({ dreams: dreamsPayload(p) });
  return p;
}
/** Save the personal/school goals list (device + cloud). */
export function saveGoalList(list) {
  const p = savePreferences({ goalsList: list, goalsAt: Date.now(), updatedAt: Date.now() });
  cloudSave({ dreams: dreamsPayload(p), goals: list });
  return p;
}

let synced = { account: "", promise: null };
/**
 * Pull the student's saved dreams/goals once per page load and merge by
 * timestamp: the newer copy wins; a device with data the cloud lacks uploads it.
 * Resolves true when the on-screen data changed.
 */
export function syncFromCloud() {
  const account = loginScope();
  if (!canSync(account)) return Promise.resolve(false);
  if (synced.account === account && synced.promise) return synced.promise;
  const promise = (async () => {
    const remote = await request("GET", null, "/api/store", account);
    if (!remote || !canSync(account)) {
      if (synced.promise === promise) synced.promise = null;
      return false;
    }
    const p = preferences();
    const rd = remote.dreams;
    const patch = {};
    const newerDream = (rd?.updatedAt || 0) > (p.updatedAt || 0);
    if (newerDream) {
      Object.assign(patch, {
        career: rd.career || "", school: rd.school || "", motivation: rd.motivation || "",
        target: Number.isFinite(rd.target) ? rd.target : p.target, goals: rd.goals || {},
        dreamDone: !!rd.dreamDone, gradesDone: !!rd.gradesDone, updatedAt: rd.updatedAt,
      });
      if (rd.name && !p.name) patch.name = rd.name;
    }
    // The list may have been edited independently of the course targets.
    if (Array.isArray(remote.goals) && (rd?.goalsAt || 0) > (p.goalsAt || 0)) {
      patch.goalsList = remote.goals;
      patch.goalsAt = rd.goalsAt;
    }
    const changed = Object.keys(patch).length > 0;
    const merged = changed ? savePreferences(patch) : p;
    if (changed && pending?.account === account) {
      pending.body.dreams = dreamsPayload(merged);
      if (patch.goalsList) delete pending.body.goals;
    }
    const uploadGoals = (p.goalsAt || 0) > (rd?.goalsAt || 0);
    if (uploadGoals || (p.updatedAt || 0) > (rd?.updatedAt || 0)) {
      cloudSave({ dreams: dreamsPayload(merged), ...(uploadGoals ? { goals: merged.goalsList } : {}) });
    }
    // Callers redraw after a merge. A redraw must not replay the change and
    // recursively render the Dreams screen forever.
    if (synced.promise === promise) synced.promise = Promise.resolve(false);
    return changed;
  })().catch(() => {
    if (synced.promise === promise) synced.promise = null;
    return false;
  });
  synced = { account, promise };
  return promise;
}
