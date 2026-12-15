import { test } from "node:test";
import assert from "node:assert/strict";
import { recentMessages, sharedCourses, formatReply } from "../frontend/js/assistant.js";
import { requestSignal } from "../frontend/js/request-signal.js";

test("only the active conversation and latest attachments go to the assistant", () => {
  const photo = { mime: "image/jpeg", data: "example", url: "preview" };
  const messages = [
    { role: "user", text: "Earlier question", images: [photo] },
    { role: "assistant", text: "Earlier answer" },
    { role: "user", text: "New question", images: [photo] },
  ];
  const current = recentMessages(messages, 2);
  assert.deepEqual(current, [{ role: "user", text: "New question", images: [{ mime: "image/jpeg", data: "example" }] }]);
  assert.equal("images" in recentMessages(messages, 0)[0], false);
  assert.equal(recentMessages([...messages, ...messages, ...messages, ...messages, ...messages], 0).length <= 12, true);
});

test("grade sharing excludes personal course labels, room numbers and feedback", () => {
  const [course] = sharedCourses([{ code: "ENG4U1-03", name: "Private label", teacher: "Example", currentMark: 81,
    evaluations: [{ name: "Essay", percent: 90, feedback: "Comments", category: "Writing", weight: 2 }] }]);
  assert.deepEqual(course, { name: "ENG4U1", mark: 81, items: [
    { name: "Essay", category: "Writing", percent: 90, weight: 2, date: "" },
  ] });
  assert.equal(sharedCourses([{ code: "Unstructured description", name: "Other details" }])[0].name, "Course 1");
  assert.match(formatReply("**a < b**"), /<b>a &lt; b<\/b>/);
});

test("older browser fallback cancels when the view closes or the deadline passes", async (t) => {
  const original = AbortSignal.timeout;
  t.after(() => { AbortSignal.timeout = original; });
  AbortSignal.timeout = undefined;
  const parent = new AbortController();
  const child = requestSignal(500, parent.signal);
  parent.abort();
  assert.equal(child.aborted, true);
  const delayed = requestSignal(1);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(delayed.aborted, true);
});
