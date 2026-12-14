import { test } from "node:test";
import assert from "node:assert/strict";
import { renderCourses } from "../frontend/js/courses.js";

test("both refresh controls reach the server and keep saved cards on a network failure", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
    delete globalThis.localStorage;
    delete globalThis.sessionStorage;
  });
  const entries = new Map([["ta_student_number", "123"], ["ta_cred", "demo-box"]]);
  globalThis.localStorage = { getItem: (k) => entries.get(k) ?? null };
  globalThis.sessionStorage = { getItem: () => null };
  let attempts = 0;
  globalThis.fetch = async () => { attempts++; throw new Error("offline"); };
  for (const tag of ["span", "button"]) {
    const status = { matches: (name) => name === tag, setAttribute(name, value) { this[name] = value; } };
    const refresh = { classList: new Set(["is-spinning"]), removeAttribute(name) { delete this[name]; }, "aria-busy": true };
    refresh.classList.remove = refresh.classList.delete;
    const container = {
      isConnected: true, dataset: {}, innerHTML: "saved cards",
      querySelector: (s) => s === ".g-header-title .g-status" ? status : s === "[data-refresh]" && tag === "span" ? refresh : null,
    };
    const update = renderCourses(container, { refresh: true });
    assert.equal(status.textContent, "Refreshing…");
    assert.equal(await update, false);
    assert.equal(container.innerHTML, "saved cards");
    assert.match(status.textContent, /Refresh failed/);
    if (tag === "button") assert.match(status["aria-label"], /Retry/);
    else {
      assert.equal(refresh.classList.has("is-spinning"), false);
      assert.equal(refresh["aria-busy"], undefined);
    }
  }
  assert.equal(attempts, 2);
});
