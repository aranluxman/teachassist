// A local copy of the actual app. No credentials, production services or
// third-party requests. Uses the WebDriver binaries on the test host.
// Install a matching browser/driver on PATH to run the same test locally.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const mime = {
  html: "text/html", js: "text/javascript", css: "text/css", json: "application/json",
  webmanifest: "application/manifest+json", png: "image/png", webp: "image/webp", svg: "image/svg+xml",
};
async function serve(t) {
  const api = { offline: false, marks: 0, chats: [] };
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    // Test a phone-sized viewport even on browsers with a minimum window width.
    res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:");
    if (path === "/frame") {
      res.setHeader("Content-Type", "text/html");
      return res.end('<!doctype html><iframe width="375" height="812" src="/index.html"></iframe>');
    }
    if (path.startsWith("/api/")) {
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Cache-Control", "no-store");
      if (path === "/api/chat" && req.method === "POST") {
        let message = "";
        for await (const chunk of req) message += chunk;
        api.chats.push(JSON.parse(message));
        return res.end(JSON.stringify({ reply: "Fixture response", remaining: 10 }));
      }
      if (path === "/api/marks" && req.method === "POST") {
        api.marks++;
        if (api.offline) { res.statusCode = 503; return res.end("{}"); }
        res.setHeader("X-TeachAssist-Cred", "test-only");
        res.setHeader("X-TeachAssist-Session", "test-session");
        return res.end(JSON.stringify([{ code: "MTH1W1-02", name: "Math", currentMark: 86, evaluations: [
          { name: "Knowledge", category: "Knowledge", summary: true, weight: 100, courseWeight: 70, percent: 90 },
          { name: "Final/Culminating", category: "Final", summary: true, weight: 30, courseWeight: 30, percent: 0 },
        ] }]));
      }
      return res.end("{}");
    }
    if (api.staticOffline) { res.statusCode = 503; return res.end("Unavailable"); }
    const file = path === "/" ? "/index.html" : path;
    const type = mime[file.split(".").pop()];
    if (type && /^\/[a-zA-Z0-9_./-]+$/.test(file) && !file.includes("..")) {
      try {
        const content = await readFile(new URL("../frontend" + file, import.meta.url));
        res.setHeader("Content-Type", type);
        return res.end(content);
      } catch { /* missing asset */ }
    }
    res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  return { api, url: "http://127.0.0.1:" + server.address().port + "/frame" };
}

async function waitFor(check, label) {
  const stop = Date.now() + 10000;
  do {
    if (await check()) return;
    await delay(80);
  } while (Date.now() < stop);
  assert.fail("Timed out waiting for " + label);
}

async function connect(t, binary, options) {
  const portPicker = createServer().listen(0, "127.0.0.1");
  await once(portPicker, "listening");
  const port = portPicker.address().port;
  await new Promise(resolve => portPicker.close(resolve));
  const args = binary === "safaridriver" ? ["-p", String(port)] : ["--port=" + port];
  const driver = spawn(binary, args, { stdio: "ignore" });
  t.after(() => driver.kill());
  const base = "http://127.0.0.1:" + port;
  await waitFor(() => fetch(base + "/status").then(r => r.ok, () => false), binary);
  const call = async (path, body, method = "POST") => {
    const res = await fetch(base + path, {
      method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      // A cold Firefox launch on a busy runner can take over 25 seconds.
      signal: AbortSignal.timeout(path === "/session" ? 60000 : 25000),
    });
    const { value } = await res.json();
    if (!res.ok) throw new Error(path + ": " + value.message);
    return value;
  };
  const session = await call("/session", { capabilities: { alwaysMatch: options } });
  const root = "/session/" + session.sessionId;
  t.diagnostic(session.capabilities.browserName + " " + session.capabilities.browserVersion);
  const send = (path, body = {}) => call(root + path, body);
  const execute = (script, ...args) => send("/execute/sync", { script, args });
  const find = async (css) => {
    await waitFor(() => execute("return !!document.querySelector(arguments[0])", css), css);
    const element = await send("/element", { using: "css selector", value: css });
    return "/element/" + element["element-6066-11e4-a52e-4f735466cecf"];
  };
  const click = async (css) => {
    const element = await find(css);
    // Driver auto-scroll aligns the target with the bottom edge, behind the
    // floating tab bar. Scroll it into view, then use a real WebDriver click.
    await execute("document.querySelector(arguments[0]).scrollIntoView({block:'center',behavior:'instant'})", css);
    await send(element + "/click");
  };
  const accessibleName = (el) => call(root + "/element/" + el["element-6066-11e4-a52e-4f735466cecf"] + "/computedlabel", undefined, "GET");
  const type = async (css, text) => send(await find(css) + "/value", { text });
  const key = (value) => send("/actions", { actions: [{
    type: "key", id: "keyboard", actions: [{ type: "keyDown", value }, { type: "keyUp", value }],
  }] });
  const visit = async (url) => { await send("/url", { url }); await send("/frame", { id: 0 }); };
  return { visit, click, type, key, find, execute, accessibleName, confirm: () => send("/alert/accept"), close: () => call(root, undefined, "DELETE") };
}

const safari = process.env.TA_TEST_SAFARI === "1";
const browsers = safari ? [["safaridriver", { browserName: "safari" }]] : [
  ["chromedriver", { browserName: "chrome", "goog:chromeOptions": { args: ["--headless", "--force-prefers-reduced-motion", "--disable-dev-shm-usage"] } }],
  ["geckodriver", { browserName: "firefox", "moz:firefoxOptions": { args: ["-headless"], prefs: { "ui.prefersReducedMotion": 1 } } }],
];
for (const [binary, options] of browsers) {
  const available = spawnSync(binary, ["--version"], { timeout: 3000 }).status === 0;
  test(binary + " sign-in, refresh recovery, demo and narrow layouts", {
    skip: available || safari ? false : binary + " is not installed", timeout: 150000,
  }, async (t) => {
    assert.ok(available, binary + " is required for the selected browser test");
    const { url, api } = await serve(t);
    const { visit, click, type, key, find, execute, accessibleName, confirm, close } = await connect(t, binary, options);
    const unnamed = [];
    const checkLabels = async (screen) => {
      // Smoke check the rendered controls. This does not replace a screen reader review.
      const controls = await execute(`
        // Closed details can report layout rectangles for links even when the
        // browser correctly excludes their contents from the accessibility tree.
        const usable = el => el.getClientRects().length && !el.closest("[inert], [aria-hidden=true]")
          && (el.matches("summary") || !el.closest("details:not([open])"))
          && getComputedStyle(el).visibility === "visible";
        return [...document.querySelectorAll("button,summary,a[href],input,select,textarea,[contenteditable=true],img:not([alt])")]
          .filter(usable).map(el => ({
            element: el, image: el.localName === "img",
            id: el.localName + "#" + el.id + "." + el.className + " " + Object.keys(el.dataset).join(" ")
          }));
      `);
      for (const { element, image, id } of controls) {
        if (image || !(await accessibleName(element))?.trim()) unnamed.push(screen + " " + id);
      }
    };
    const fits = async (screen) => {
      await checkLabels(screen);
      const [width, content] = await execute("return [innerWidth, document.documentElement.scrollWidth]");
      assert.ok(width <= 390 && content <= width + 1, screen + " width " + content + " for " + width);
    };
    try {
      await visit(url);
      await find("#auth-submit:enabled");
      await click(".how-signin > summary");
      await find(".how-signin[open] a");
      await fits("Sign in");
      await click(".how-signin > summary");
      await click("#auth-submit");
      await find('#student[aria-invalid="true"]');
      await type("#student", "1000");
      await click("#auth-submit");
      await type("#password", "fixture only");
      await click("#change-number");
      assert.equal(await execute("return document.querySelector('#password').value"), "");
      await click("#auth-submit");
      await type("#password", "fixture only");
      await click("#shared-device");
      await click("#auth-submit");
      await find(".course-card");
      assert.equal(await execute("return localStorage.getItem('ta_student_number')"), null);
      assert.equal(await execute("return sessionStorage.getItem('ta_student_number')"), "1000");
      api.offline = true;
      await click("[data-refresh]");
      await waitFor(() => execute("return document.querySelector('.g-status')?.textContent.includes('failed')"), "failed refresh");
      assert.match(await execute("return document.querySelector('.course-card').innerText"), /86\.0/);
      for (const width of [320, 390, 1024, 375]) {
        await execute("frameElement.width = arguments[0]", width);
        await waitFor(() => execute("return innerWidth === arguments[0]", width), "viewport resize");
        const issues = await execute(`
          const status = document.querySelector(".g-status");
          const title = document.querySelector(".g-header-title h1");
          return [document.documentElement, title, status].map(el => el.scrollWidth - el.clientWidth);
        `);
        assert.ok(issues.every(diff => diff <= 1), "Dashboard clipping at " + width + "px: " + issues);
      }
      api.offline = false;
      await click("[data-refresh]");
      await waitFor(() => execute("return document.querySelector('.g-status')?.textContent.includes('Updated')"), "refresh recovery");
      await click("[data-schedule]");
      await find(".sheet-backdrop.show [data-calendar]");
      await fits("Class schedule");
      await click(".sheet-backdrop.show [data-calendar]");
      await click(".sheet-backdrop.show [data-fix]");
      await find(".sheet-backdrop.show .manage-card");
      await fits("Manage courses");
      const setTime = async (key, value) => execute(`
        const input = document.querySelector('.sheet-backdrop.show [data-k=' + arguments[0] + ']');
        input.value = arguments[1];
        input.dispatchEvent(new Event('input', { bubbles: true }));
      `, key, value);
      await setTime("start", "09:00");
      await setTime("end", "08:00");
      await find(".manage-card [role=alert]:not([hidden])");
      await setTime("end", "10:15");
      await find(".manage-card [role=alert][hidden]");
      await click(".sheet-backdrop.show [data-back]");
      await click(".sheet-backdrop.show [data-calendar]");
      await find(".sheet-backdrop.show a.sched-add");
      const calendarLink = new URL(await execute("return document.querySelector('.sheet-backdrop.show a.sched-add').href"));
      assert.equal(calendarLink.origin, "https://calendar.google.com");
      assert.match(calendarLink.searchParams.get("dates"), /T090000\/\d{8}T101500$/);
      assert.equal(calendarLink.searchParams.get("ctz"), "America/Toronto");
      await key("\uE00C");
      await waitFor(() => execute("return !document.querySelector('[role=dialog]')"), "dismiss timetable");
      await click(".course-card");
      await find("#screen-detail:not(.hidden) [data-back]");
      await fits("Course detail");
      assert.equal(await execute("return location.hash"), "#course/MTH1W1-02");
      assert.equal(await execute("return !!document.querySelector('#screen-detail [aria-label=\"Grade progression\"]')"), false);
      await execute("document.querySelector('#screen-detail button[data-seg=evals][aria-selected=true]').focus()");
      await key("\uE014"); // Right arrow
      await find("#seg-content .ev-breakdown");
      assert.equal(await execute("return document.activeElement.dataset.seg"), "breakdown");
      const breakdown = await execute("return document.querySelector('#seg-content .ev-breakdown').innerText");
      assert.match(breakdown, /Weight: 70/);
      assert.match(breakdown, /No Mark/i);
      await fits("Category breakdown");
      await click("#screen-detail [data-back]");
      await find("#screen-courses:not(.hidden) .course-card");
      await click('#tabbar [data-tab="guidance"]');
      await click(".gh-ai-btn");
      await find(".ai-app");
      await fits("Study assistant");
      const ask = async text => {
        await type("#ai-input", text);
        await click(".ai-send");
        await find(".ai-app [data-new]:enabled");
        await find(".ai-msg.ai-assistant:not(.ai-typing)");
      };
      await ask("First question");
      assert.equal("marks" in api.chats[0], false);
      await click("#ai-share-input");
      await ask("With marks");
      assert.equal(api.chats[1].marks[0].mark, 86);
      assert.deepEqual(api.chats[1].marks[0].items, []);
      await click("#ai-share-input");
      await ask("Without marks");
      assert.equal("marks" in api.chats[2], false);
      assert.deepEqual(api.chats[2].messages, [{ role: "user", text: "Without marks" }]);
      await click("#ai-share-input");
      await click("#screen-guidance .back-btn");
      await click(".gh-ai-btn");
      await find("#ai-share-input:not(:checked)");
      await click(".ai-app [data-new]");
      await find(".ai-hello");
      await click('#tabbar [data-tab="settings"]');
      await click('[data-row="account"]');
      await find("[data-signout]");
      await fits("Account");
      await click("[data-signout]");
      await confirm();
      await find("#auth-submit:enabled");
      assert.equal(await execute("return sessionStorage.getItem('ta_student_number')"), null);
      assert.equal(await execute("return Object.keys(sessionStorage).some(k => k.startsWith('ta-tools:') || k.startsWith('ta-session:'))"), false);
      assert.equal(await execute("return localStorage.getItem('ta_student_number')"), null);
      await click("#demo-btn");
      await find("#screen-courses .course-card");
      const before = api.marks;
      await fits("Courses");
      await click("[data-privacy]");
      await find(".course-card .g-masked");
      assert.equal(await execute("return !!document.querySelector('#screen-courses .gauge-arc')"), false);
      assert.equal(await execute("return document.querySelector('#screen-courses .g-gauge').getAttribute('aria-label')"), "Mark hidden");
      await click('#tabbar [data-tab="guidance"]');
      await find(".gh-hub");
      await execute("frameElement.width = 320");
      await waitFor(() => execute("return innerWidth === 320"), "narrow Guidance");
      await find(".gh-pill[data-edit]");
      await checkLabels("Narrow Guidance");
      await click(".gh-pill[data-edit]");
      await find("#screen-profile .profile-hero");
      await fits("Student profile");
      await click("#screen-profile [data-edit]");
      await find("#student-name");
      await checkLabels("Edit profile");
      await type("#student-name", "Example Student");
      await type("#student-school", "Sample School");
      await click(".sheet-backdrop.show form button.btn");
      await waitFor(() => execute("return document.querySelector('.profile-hero h2')?.textContent.includes('Example Student')"), "save profile");
      await click("#screen-profile [data-back]");
      await find("#screen-guidance:not(.hidden) .gh-who");
      assert.match(await execute("return document.querySelector('.gh-who').innerText"), /Example Student/);
      await execute("frameElement.width = 375");
      await waitFor(() => execute("return innerWidth === 375"), "restore Guidance viewport");
      const sections = await execute("return document.querySelectorAll('#screen-guidance details.disclosure').length");
      assert.ok(sections > 0);
      for (let i = 0; i < sections; i++) await click("#screen-guidance details.disclosure:not([open]) > summary");
      assert.ok(await execute("return document.querySelectorAll('#screen-guidance details[open] .link-row').length > 0"));
      await fits("Guidance");
      for (let i = 0; i < sections; i++) await click("#screen-guidance details.disclosure[open] > summary");
      await click(".gh-cal-btn:not(.gh-ai-btn)");
      await find(".cal-app");
      await fits("Calendar");
      await execute("document.querySelector('.cal-tabs [aria-selected=true]').focus()");
      await key("\uE014");
      await find('.cal-tabs [data-tab=upcoming][aria-selected=true]');
      await key("\uE012");
      await find(".cal-grid");
      const gridDay = () => execute("return document.activeElement.dataset.day");
      await execute("document.querySelector('.cal-cell[tabindex=\"0\"]').focus()");
      const originalDay = await gridDay();
      assert.ok(originalDay);
      await key("\uE014");
      assert.notEqual(await gridDay(), originalDay);
      await key("\uE012");
      assert.equal(await gridDay(), originalDay);
      assert.equal(await execute("return document.querySelectorAll('.cal-cell[tabindex=\"0\"]').length"), 1);
      assert.equal(await execute("return document.querySelector('.cal-app [data-push]').checked"), false,
        "no device reminders before permission is granted");
      await click(".cal-app [data-add]");
      await find('[role="dialog"]');
      await checkLabels("Add event");
      assert.equal(await execute("return document.querySelector('.shell').inert"), true);
      await key("\uE004"); // Tab
      assert.equal(await execute("return !!document.activeElement.closest('[role=dialog]')"), true);
      await key("\uE00C"); // Escape
      const closed = () => waitFor(() => execute("return !document.querySelector('[role=dialog]')"), "close sheet");
      await closed();
      assert.equal(await execute("return document.querySelector('.shell').inert"), false);
      await click(".cal-app [data-add]");
      await type("#cal-title", "Fixture");
      await click('[role="dialog"] [type=submit]');
      await closed();
      await waitFor(() => execute("return document.querySelector('.cal-app').innerText.includes('Fixture')"), "new calendar event");
      await click("#screen-guidance .back-btn");
      await click(".gh-notes-btn:not(.gh-cal-btn)");
      await find(".nb-blank");
      await fits("Notes");
      await click(".nb-new");
      await checkLabels("Note editor");
      await type("#nb-title", "Sample note");
      await type(".nb-body", "Made up text");
      await click('#tabbar [data-tab="guidance"]');
      await click(".gh-notes-btn:not(.gh-cal-btn)");
      await click(".nb-note");
      assert.equal(await execute("return document.querySelector('#nb-title').value"), "Sample note");
      assert.match(await execute("return document.querySelector('.nb-body').innerText"), /Made up text/);
      await click('#tabbar [data-tab="guidance"]');
      await click(".gh-choose-school");
      await find(".school-list button");
      await fits("School map fallback");
      await click('#tabbar [data-tab="settings"]');
      await find("#screen-settings:not(.hidden) h1");
      await fits("Settings");
      await click('#tabbar [data-tab="dreams"]');
      await find("#screen-dreams:not(.hidden) h1");
      await fits("Dreams");
      await waitFor(() => execute("return !!navigator.serviceWorker?.controller"), "offline shell active");
      api.staticOffline = true;
      await execute("location.assign('/app#courses')");
      await waitFor(() => execute("return location.pathname === '/app' && !!document.querySelector('#screen-courses .course-card')"), "reopen clean app URL from cache");
      await click('#tabbar [data-tab="guidance"]');
      await find(".gh-hub");
      await click(".gh-notes-btn:not(.gh-cal-btn)");
      await find(".nb-note");
      assert.equal(api.marks, before, "demo does not contact the marks service");
      assert.deepEqual([...new Set(unnamed)], [], "Visible controls need names and images need alt text");
    } finally { await close(); }
  });
}
