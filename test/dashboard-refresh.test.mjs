import { test } from "node:test";
import assert from "node:assert/strict";
import { dashboardStatus, renderCourses } from "../frontend/js/courses.js";
import { updatesBetween, lastRealMarks, snapshotAverage, snapshotTerms, markSource } from "../frontend/js/ta-client.js";
import { snapshotChanges } from "../frontend/js/history.js";
import { evaluationImpact } from "../frontend/js/course-detail.js";

test("a successful check distinguishes saved marks from freshly posted marks", () => {
  const at = new Date().toISOString();
  const rows = [{ currentMark: 80 }, { currentMark: 91, saved: true }];
  assert.equal(dashboardStatus(rows, at), "Checked just now · 1 saved mark");
  assert.equal(dashboardStatus(rows, at, true), "Last saved just now");
  assert.equal(dashboardStatus(rows, null, true), "Last saved marks");
  assert.equal(dashboardStatus(rows.slice(0, 1), at), "Updated just now");
});

test("the dashboard delta follows the same term filter as the displayed average", () => {
  const before = { overall: 80, marks: { active: 75, old: 85 } };
  const after = { overall: 75, marks: { active: 80, old: 70 } };
  const updates = updatesBetween(before, after, new Set(["active"]));
  assert.deepEqual(updates.map(({ label, from, to }) => [label, from, to]),
    [["Overall Average", 75, 80], ["active", 75, 80]]);
  assert.deepEqual(updates[0].courses.map(c => c.code), ["active"]);
  assert.deepEqual(updatesBetween(before, after, new Set()), []);
});

test("a first weighted task has no earlier weighted average to compare against", () => {
  const task = { percent: 90, weight: 2 };
  const practice = { percent: 70, weight: 0 };
  assert.equal(evaluationImpact(task, [practice, task]), null);
  assert.equal(evaluationImpact(practice, [practice, task]), 0);
  assert.equal(evaluationImpact(task, [task, { percent: 60, weight: 1 }]), 20);
});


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

test("a later enrollment in the same course starts without earlier marks, charts or alerts", () => {
  const course = { code: "ENG", name: "English 2026-02-02 ~ 2026-06-26" };
  const terms = snapshotTerms([course]);
  const codes = new Set(["ENG"]);
  const old = { date: "2026-01-29T10:00:00Z", marks: { ENG: 88 } };
  const priorTerm = { ...old, date: "2026-02-05T10:00:00Z", terms: { ENG: Date.UTC(2025, 8, 2) } };
  const current = { terms, marks: { ENG: 82 } };
  for (const before of [old, priorTerm]) {
    assert.equal(snapshotAverage(before, codes, terms), null);
    assert.deepEqual(lastRealMarks([course], [before]), [course]);
    assert.deepEqual(snapshotChanges(before, current), []);
    assert.deepEqual(updatesBetween(before, current, codes), []);
  }
  assert.equal(lastRealMarks([course], [current])[0].currentMark, 82);
  for (const kind of ["midterm", "estimate"]) {
    assert.deepEqual(lastRealMarks([course], [{ ...current, kinds: { ENG: kind } }]), [course]);
  }
});

test("a saved estimate never looks like a new official mark", () => {
  const course = { evaluationsSaved: true, evaluations: [{ percent: 80 }] };
  assert.equal(markSource(course), "Saved estimate");
  assert.equal(markSource({ ...course, currentMark: 86 }), "Current mark");
  assert.equal(markSource({ midterm: 74, saved: true }), "Saved midterm");
});
