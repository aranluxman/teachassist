import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { runInNewContext } from "node:vm";

const origin = "https://fixture.invalid";
const file = path => new URL("../frontend/" + path, import.meta.url);
const read = path => readFileSync(file(path), "utf8");
const code = read("notifications-sw.js");
function fixture() {
  const listeners = {}, entries = new Map(), deleted = [];
  const cache = {
    match: async key => entries.get(key)?.clone(),
    put: async (key, value) => { entries.set(key, value); },
  };
  const caches = {
    open: async name => { assert.equal(name, manifest.SHELL); return cache; },
    keys: async () => ["another-app", "ta-shell-v1", manifest.SHELL, "ta-shell-v2"],
    delete: async name => deleted.push(name),
  };
  const self = {
    registration: { scope: origin + "/" },
    location: new URL(origin),
    clients: { claim() {} }, skipWaiting() {},
    addEventListener: (name, fn) => { listeners[name] = fn; },
  };
  const state = { fetch: async key => new Response(String(key)) };
  const manifest = runInNewContext(code + "\n;({SHELL, PRECACHE, OPTIONAL})",
    { self, URL, Response, caches, fetch: (...args) => state.fetch(...args) });
  async function dispatch(type, request) {
    let response;
    const tasks = [];
    listeners[type]({ request, waitUntil: p => tasks.push(p), respondWith: p => { response = p; } });
    const result = await response;
    await Promise.all(tasks);
    return result;
  }
  const get = (path, options) => dispatch("fetch", new Request(new URL(path, origin), options));
  return { get, dispatch, manifest, state, cache, entries, deleted, caches };
}

test("offline installation contains the entire boot graph and actual assets", async () => {
  const { dispatch, manifest, entries } = fixture();
  await dispatch("install");
  const all = new Set([...manifest.PRECACHE, ...manifest.OPTIONAL]);
  for (const path of all) assert.ok(existsSync(file(path)), path + " exists");
  for (const html of ["index.html", "app.html"]) {
    for (const [, asset] of read(html).matchAll(/(?:src|href)="((?:css|icons|js)\/[^"]+|manifest.webmanifest)"/g)) {
      assert.ok(entries.has(origin + "/" + asset), asset + " available offline");
    }
  }
  for (const path of all) {
    if (!path.endsWith(".js")) continue;
    const core = manifest.PRECACHE.includes(path);
    for (const [, dynamic, dependency] of read(path).matchAll(/(?:\bfrom\s*|\bimport\s*(\(\s*)?)["']\.\/([-\w.]+\.js)["']/g)) {
      assert.ok(all.has("js/" + dependency), "recognized dependency of " + path);
      if (!dynamic && core) assert.ok(entries.has(origin + "/js/" + dependency), "precache " + dependency);
    }
  }
  assert.ok(!entries.has(origin + "/js/assistant.js"), "optional views load on demand");
});

test("only the app's own cache versions are retired, and clean paths open offline", async () => {
  const { get, dispatch, state, deleted } = fixture();
  await dispatch("install");
  await dispatch("activate");
  assert.deepEqual(deleted, ["ta-shell-v1", "ta-shell-v2"]);
  state.fetch = async () => { throw new Error("offline"); };
  assert.equal(await (await get("/app")).text(), origin + "/app.html");
  assert.equal(await (await get("/?password")).text(), origin + "/index.html");
  assert.equal(await (await get("/js/ta-client.js")).text(), origin + "/js/ta-client.js");
  state.fetch = async () => new Response("unavailable", { status: 503 });
  assert.equal(await (await get("/app")).text(), origin + "/app.html");
});

test("API calls, private responses, dynamic URLs and other origins never enter the cache", async () => {
  const { get, entries, state } = fixture();
  for (const path of ["/api/marks", "/api/store", "/api/notes", "/api/chat", "/unknown", "https://other.invalid/app"]) {
    assert.equal(await get(path), undefined);
  }
  assert.equal(await get("/app", { method: "POST" }), undefined);
  assert.equal(await get("/app", { headers: { Authorization: "fixture" } }), undefined);
  await get("/app?test=example");
  for (const directive of ["private", "public, no-store"]) {
    state.fetch = async () => new Response("fixture", { headers: { "Cache-Control": directive } });
    await get("/app");
  }
  assert.equal(entries.size, 0);
});

test("storage and quota errors cannot replace a good live response", async () => {
  const { get, state, cache, caches } = fixture();
  state.fetch = async () => new Response("live");
  cache.put = async () => { throw new Error("quota"); };
  assert.equal(await (await get("/app")).text(), "live");
  caches.open = async () => { throw new Error("storage blocked"); };
  assert.equal(await (await get("/app")).text(), "live");
});
