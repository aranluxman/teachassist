import { createTeachAssistSession, TeachAssistError, extractCookies } from "./teachassist-session.js";
import { issueSession, subjectFor } from "./session.js";
import { sealCredential, openCredentialBox, loginRevoked } from "./vault.js";
import { sessionKeys, vaultKeys, idKey } from "./keys.js";
/**
 * TeachAssist sign-in service. Student POSTs use only the submitted credentials
 * and return that student's marks without storing them in the owner cache.
 * Owner GET/debug/cache routes remain protected by API_KEY. The daily cron is
 * an optional owner-only feature using TA_USERNAME/TA_PASSWORD secrets.
 */

// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  CONFIG — EDIT THESE AFTER INSPECTING YOUR BROWSER'S NETWORK TAB           ║
// ╚══════════════════════════════════════════════════════════════════════════╝

// --- CORS -------------------------------------------------------------------
// Only this single origin (your dashboard) is allowed to call the Worker from
// a browser. Use the exact scheme + host (+ port). Use "*" ONLY for quick
// throwaway testing — locking this down is one of the hard requirements.
// Origin only (scheme + host, no path, no trailing slash) — CORS matches origin.
const DASHBOARD_ORIGIN = "https://ta.intelligentautomations.ca";

// --- Optional shared-secret gate -------------------------------------------
// When true, owner GET/debug/cache requests must send API_KEY.
// Student POST sign-ins never require this administrative secret. Set the secret with:
//   wrangler secret put API_KEY
const REQUIRE_API_KEY = true;
const API_KEY_HEADER = "x-api-key";

// --- TeachAssist endpoints --------------------------------------------------
// The base origin and the URLs the login flow touches. Values below are
// verified against the live site's Network tab.
const TA_ORIGIN = "https://ta.yrdsb.ca";

// The login form POST target from the current TeachAssist login redirect.
const LOGIN_URL = `${TA_ORIGIN}/yrdsb/index.php`;

// The marks-list page base. The Worker appends ?student_id=NNNN using the
// student_id TeachAssist assigns at login (read from the login response), so it
// works for whichever account signs in — no hardcoded id.
const COURSE_LIST_URL = `${TA_ORIGIN}/live/students/listReports.php`;

// The per-course report page. The Worker appends ?subject_id=..&student_id=..
// using the subject_id scraped from each course link and your student_id, so a
// relative href in the HTML does not matter — only this base path matters.
const REPORT_URL_BASE = `${TA_ORIGIN}/live/students/viewReport.php`;

// Courses marked by Overall Expectation (e.g. SNC2D) leave viewReport.php empty
// and list their tasks on this page instead, under "Assessment Tasks".
const OE_REPORT_URL_BASE = `${TA_ORIGIN}/live/students/viewReportOE.php`;

// --- Login form field names -------------------------------------------------
// The EXACT form field names submitted by the login <form>. `extra` holds the
// constant hidden/submit fields in the page.
const LOGIN_FIELDS = {
  username: "username",
  password: "password",
  extra: {
    subject_id: "0",
    submit: "Login",
  },
};

// --- Session cookie ---------------------------------------------------------
// The cookie TeachAssist sets to carry the logged-in session. The Worker
// captures it from the login response's Set-Cookie header and sends it on every
// subsequent request.
const SESSION_COOKIE_NAME = "session_token";

// --- Report fetching --------------------------------------------------------
// When true, the Worker also opens each course's report page and parses the
// per-assessment evaluation rows. Set false for a faster, marks-only response.
const FETCH_REPORTS = true;
// Time allowed for all the reports together, after the course list.
const REPORTS_MS = 15000;

// --- HTML parsing knobs -----------------------------------------------------
// TeachAssist colour-codes each strand (weight category) cell on the report
// page with a background colour. Map those colours -> human labels here. These
// four are the long-standing TeachAssist colours; "Other"/"Final" vary, so
// verify them against your own report's HTML if those rows look wrong.
const STRAND_COLOURS = {
  ffffaa: "Knowledge/Understanding",
  c0fea4: "Thinking",
  afafff: "Communication",
  ffd490: "Application",
  eeeeee: "Other", // the real report uses #eeeeee for "Other"
  dedede: "Other", // kept as an alternate
  cccccc: "Final", // "Final/Culminating"
};

// Regex used to recognise a course code such as "ENG4U", "MHF4U-01",
// "SCH3U7". Adjust if your board uses a different code shape.
const COURSE_CODE_RE = /\b([A-Z]{2,5}\d[A-Z0-9]{1,3}(?:-\d{1,2})?)\b/;

// A normal-looking browser User-Agent. Some sites reject the default fetch UA.
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0 Safari/537.36";

// Print non-sensitive structural diagnostics to `wrangler tail`. NEVER logs
// credentials, cookies or page contents. (Temporarily ON for debugging.)
const DEBUG = true;

// ╔══════════════════════════════════════════════════════════════════════════╗
// ║  END OF CONFIG — you normally don't need to edit below this line           ║
// ╚══════════════════════════════════════════════════════════════════════════╝

const { login, loginResponse, fetchWithSession, assertLoggedIn } = createTeachAssistSession({
  origin: TA_ORIGIN, loginUrl: LOGIN_URL, courseListUrl: COURSE_LIST_URL,
  fields: LOGIN_FIELDS, userAgent: BROWSER_UA,
});

export default {
  /**
   * @param {Request} request
   * @param {{ TA_USERNAME?: string, TA_PASSWORD?: string, API_KEY?: string, MARKS?: KVNamespace }} env
   * @param {{ waitUntil?: (p: Promise<any>) => void }} [ctx]
   */
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // CORS preflight — answer before any auth so the browser can proceed.
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    // Friendly root + path-normalization helpers.
    if (request.method === "GET" && url.pathname === "/") {
      return json({
        ok: true,
        service: "TeachAssist marks Worker",
        endpoint: `${url.origin}/api/marks`,
        hint: "Sign in from the dashboard; it POSTs your credentials here.",
      });
    }
    if (request.method === "GET" && /^\/api\/marks\/+$/i.test(url.pathname)) {
      return Response.redirect(`${url.origin}/api/marks${url.search}`, 308);
    }
    if (request.method === "GET" && /^\/api\/marks\/api\/marks\/?$/i.test(url.pathname)) {
      return json(
        {
          error: "The endpoint was added twice.",
          hint: "Use your Worker base URL; the app appends the /api/marks endpoint itself.",
        },
        400
      );
    }

    // Cached marks: the snapshot written by the daily Cron Trigger (and by every
    // live scrape). Lets the dashboard render instantly without a fresh, flaky
    // TeachAssist login. Shape: { scrapedAt, courses: [...] }.
    if (request.method === "GET" && url.pathname === "/api/cached") {
      if (REQUIRE_API_KEY) {
        const provided = request.headers.get(API_KEY_HEADER);
        if (!env.API_KEY || !provided || !timingSafeEqual(provided, env.API_KEY)) {
          return json({ error: "Unauthorized" }, 401);
        }
      }
      if (!env.MARKS) return json({ error: "Cache is not configured (no KV binding)." }, 503);
      const raw = await env.MARKS.get("latest");
      if (!raw) {
        return json(
          { error: "No cached marks yet.", hint: "Sign in once, or wait for the daily sync." },
          404
        );
      }
      return new Response(raw, {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8", ...corsHeaders() },
      });
    }

    // Route: GET (uses Worker secrets) or POST (browser sign-in with creds).
    if (url.pathname !== "/api/marks" || (request.method !== "GET" && request.method !== "POST")) {
      return json({ error: "Not found", hint: "Use GET or POST /api/marks" }, 404);
    }

    // Owner-only GET/debug routes keep the API-key gate. Student POSTs authenticate
    // exclusively with the credentials in that request.
    const publicSignIn = request.method === "POST" && !url.searchParams.has("debug");
    const origin = request.headers.get("Origin");
    if (origin && origin !== DASHBOARD_ORIGIN) return json({ error: "Origin not allowed." }, 403);
    if (!publicSignIn && REQUIRE_API_KEY) {
      const provided = request.headers.get(API_KEY_HEADER);
      if (!env.API_KEY || !provided || !timingSafeEqual(provided, env.API_KEY)) {
        return json({ error: "Unauthorized" }, 401);
      }
    }

    // A missing or malformed POST must NEVER fall back to the owner's secrets.
    let creds = null;
    let quick = false;
    if (request.method === "POST") {
      try {
        const reader = request.body?.getReader();
        if (!reader) throw new Error();
        let size = 0, chunks = [];
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 8192) { await reader.cancel(); return json({ error: "Sign-in request is too large." }, 413); }
          chunks.push(value);
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        const b = JSON.parse(new TextDecoder().decode(bytes));
        if (typeof b?.username !== "string" || !/^\d{1,20}$/.test(b.username.trim())) throw new Error();
        const username = b.username.trim();
        quick = b.quick === true;
        if (typeof b.password === "string" && b.password && b.password.length <= 1024) {
          creds = { username, password: b.password };
        } else if (typeof b.cred === "string" && b.cred) {
          // A sealed credential from an earlier sign-in: open it here so the
          // phone never has to keep the password itself.
          const opened = await openCredentialBox(vaultKeys(env), username, b.cred);
          // A login that was signed out (see /api/signout) can't be reused.
          if (!opened || await loginRevoked(env.REVOCATIONS, opened.loginId)) {
            return json({ error: "Please sign in again.", code: "TA_CRED_EXPIRED" }, 401);
          }
          creds = { username, password: opened.password, signedInAt: opened.signedInAt, loginId: opened.loginId };
        } else throw new Error();
      } catch {
        return json({ error: "Enter your student number and password." }, 400);
      }
    } else if (!env.TA_USERNAME || !env.TA_PASSWORD) {
      return json({ error: "Owner credentials are not configured." }, 400);
    }

    // Optional debug switches (all behind the API-key gate above; none of them
    // ever expose your password or the session cookie value):
    //   /api/marks?debug=login            -> login status/redirect metadata
    //   /api/marks?debug=courses          -> raw HTML of the marks-list page
    //   /api/marks?debug=report&subject_id=NNN -> raw HTML of one report page
//     (add &oe=1 for the Overall Expectation page, viewReportOE.php)
    const debug = url.searchParams.get("debug");

    try {
      // debug=login runs the POST directly so you can see WHY a login failed
      // (status, redirect Location, which cookies came back) without throwing.
      if (debug === "login") {
        const res = await loginResponse(env, creds);
        const jar = extractCookies(res);
        const location = res.headers.get("location") || "";
        return json({
          status: res.status,
          location,
          setCookieNames: Object.keys(jar),
          sessionCookieName: SESSION_COOKIE_NAME,
          hasSessionCookie: !!jar[SESSION_COOKIE_NAME],
          studentId: (location.match(/student_id=(\d+)/) || [])[1] || null,
          note: "No credentials or cookie values are included in this output.",
        });
      }

      // Debug helpers that need the intermediate HTML (all behind the API-key
      // gate; none ever expose the password or the session cookie value).
      if (debug === "courses" || debug === "report") {
        const session = await login(env, creds);
        const listUrl = `${COURSE_LIST_URL}?student_id=${encodeURIComponent(session.studentId)}`;
        const listHtml = session.listHtml ?? await fetchWithSession(listUrl, session, LOGIN_URL);

        // debug=courses returns the raw page so you can verify the HTML structure.
        if (debug === "courses") return text(listHtml);

        // debug=report returns one raw report page. Use &code=SNC (matched
        // against your course codes) or &subject_id=NNN. Send the key in the x-api-key header.
        assertLoggedIn(listHtml);
        const courses = await parseCourseList(listHtml);
        for (const c of courses) c.studentId = c.studentId || session.studentId;

        let sid = url.searchParams.get("subject_id");
        const code = url.searchParams.get("code");
        if (!sid && code) {
          const match = courses.find(
            (c) => c.subjectId && (c.code || "").toUpperCase().includes(code.toUpperCase())
          );
          if (match) sid = match.subjectId;
        }
        if (!sid) {
          return json(
            {
              error: "Add &code=SNC (or your course code) or &subject_id=NNN.",
              courses: courses.map((c) => ({ code: c.code, subjectId: c.subjectId })),
            },
            400
          );
        }
        const base = url.searchParams.get("oe") ? OE_REPORT_URL_BASE : REPORT_URL_BASE;
        const html = await fetchWithSession(
          `${base}?subject_id=${encodeURIComponent(sid)}&student_id=${encodeURIComponent(session.studentId)}`,
          session,
          listUrl
        );
        return text(html);
      }

      // Scrape only the selected account and return its marks.
      const out = await scrapeMarks(env, creds, { quick });
      // Only the owner GET/cron writes the shared owner cache. Student responses
      // are returned directly and are never stored in that cache.
      if (request.method === "GET") storeMarks(env, ctx, out);
      const session = publicSignIn ? await issueSession(sessionKeys(env)[0], Date.now(), await subjectFor(idKey(env), creds?.username)) : "";
      // A fresh sealed credential on every student sign-in, so its 90 days
      // restart each time the student uses the app, up to 180 days after the
      // password was last typed.
      const cred = publicSignIn && creds ? await sealCredential(vaultKeys(env)[0], creds.username, creds.password, Date.now(), creds.signedInAt, creds.loginId) : "";
      return json(out, 200, {
        ...(session ? { "X-TeachAssist-Session": session } : {}),
        ...(cred ? { "X-TeachAssist-Cred": cred } : {}),
      });
    } catch (err) {
      if (err instanceof TeachAssistError) {
        // The trace lists only steps, statuses, paths, parameter/cookie names
        // and form field names, so a student can share it safely.
        if (DEBUG && err.trace) console.log(`Sign-in ${err.code}:\n${err.trace.join("\n")}`);
        return json({ error: err.message, code: err.code, ...(err.trace ? { trace: err.trace } : {}) }, err.status);
      }
      return json({ error: "TeachAssist could not load your marks. Please try again.", code: "TA_REQUEST_FAILED" }, 502);
    }
  },

  /**
   * Cron Trigger (see [triggers] crons in wrangler.toml). Runs on a schedule,
   * logs into TeachAssist with the Worker secrets, scrapes the marks, and caches
   * them in KV so the dashboard loads instantly and stays current even when
   * nobody opens it. No request/response — failures are logged, not thrown.
   *
   * @param {ScheduledController} event
   * @param {{ TA_USERNAME?: string, TA_PASSWORD?: string, MARKS?: KVNamespace }} env
   * @param {{ waitUntil: (p: Promise<any>) => void }} ctx
   */
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runDailySync(env));
  },
};

// ============================================================================
// SCRAPE + CACHE
// ----------------------------------------------------------------------------
// The full login -> list -> per-report pipeline, factored out so BOTH the live
// request handler and the daily Cron Trigger run exactly the same scrape. The
// result is the documented course shape: { code, name, currentMark, midterm,
// evaluations }.
// ============================================================================

/**
 * Log in (with request creds or the Worker secrets), fetch the marks list and
 * each course's report, and return the assembled course array.
 *
 * @param {{ TA_USERNAME?: string, TA_PASSWORD?: string }} env
 * @param {{ username: string, password: string }|null} creds
 * @param {{ quick?: boolean }} [options]  quick: stop after the course list, so
 *   a first sign-in can open the app before any report is fetched
 */
async function scrapeMarks(env, creds, { quick = false } = {}) {
  // 1 + 2: log in; capture the session cookie + student_id.
  const session = await login(env, creds);

  // 3: fetch the marks-list page with that cookie (student_id from login).
  const listUrl = `${COURSE_LIST_URL}?student_id=${encodeURIComponent(session.studentId)}`;
  const listHtml = session.listHtml ?? await fetchWithSession(listUrl, session, LOGIN_URL);
  assertLoggedIn(listHtml);

  // 4: parse course code, name and current mark.
  const courses = await parseCourseList(listHtml);
  // Fill in the student_id from the login redirect when a link omits it.
  for (const c of courses) c.studentId = c.studentId || session.studentId;
  if (DEBUG) console.log(`Parsed ${courses.length} courses`);

  // 5: optionally fetch + parse each course's evaluation rows.
  if (FETCH_REPORTS && !quick) {
    // One slow report must not hold up every other course.
    const reportsBy = Date.now() + REPORTS_MS;
    await Promise.all(
      courses.map(async (c) => {
        if (!c.subjectId || !c.studentId) {
          c.evaluations = [];
          return;
        }
        try {
          const reportUrl =
            `${REPORT_URL_BASE}?subject_id=${encodeURIComponent(c.subjectId)}` +
            `&student_id=${encodeURIComponent(c.studentId)}`;
          // TeachAssist is often slow; one failed report gets a second try
          // instead of silently showing the course with no assignments.
          const reportHtml = await fetchWithSession(reportUrl, session, COURSE_LIST_URL, reportsBy)
            .catch(() => fetchWithSession(reportUrl, session, COURSE_LIST_URL, reportsBy));
          // Prefer the per-assignment table; fall back to category rows only
          // if there are no assignments and no OE tasks (below).
          c.evaluations = parseAssignments(reportHtml);
          // The report carries the calculated "Course" mark even when the list
          // page only says "please see teacher". Use it as currentMark.
          const cm = parseReportCourseMark(reportHtml);
          if (cm != null && c.currentMark == null) c.currentMark = cm;
          // Overall-Expectation courses keep their tasks on a second page.
          if (!c.evaluations.length) {
            try {
              const oeHtml = await fetchWithSession(
                reportUrl.replace(REPORT_URL_BASE, OE_REPORT_URL_BASE),
                session,
                COURSE_LIST_URL,
                reportsBy
              );
              c.evaluations = parseOEEvaluations(oeHtml);
            } catch (err) {
              // Not an OE course: keep the empty list. Out of time is not the
              // same as "nothing posted", so the saved assignments are kept.
              if (err?.code === "TA_TIMEOUT") c.reportError = safeMessage(err);
            }
          }
          if (!c.evaluations.length) c.evaluations = await parseEvaluations(reportHtml);
        } catch (err) {
          // One bad report should not sink the whole response.
          c.evaluations = [];
          c.reportError = safeMessage(err);
        }
      })
    );
  } else {
    for (const c of courses) c.evaluations = [];
  }

  // 6: project to the documented shape only.
  return courses.map((c) => ({
    code: c.code,
    name: c.name,
    currentMark: realMark(c.currentMark),
    midterm: realMark(c.midterm),
    evaluations: c.evaluations,
    ...(quick && c.subjectId ? { evaluationsPending: true } : {}),
    ...(c.reportError ? { reportError: c.reportError } : {}),
  }));
}

/**
 * Best-effort cache of a fresh scrape to KV: a `latest` snapshot the dashboard
 * reads on load, plus a compact per-day `snapshot:YYYY-MM-DD` history row. Never
 * throws — a cache miss must not break the live response. Pass `ctx` to defer
 * the writes past the response (waitUntil); pass null to await them (Cron).
 *
 * @param {{ MARKS?: KVNamespace }} env
 * @param {{ waitUntil?: (p: Promise<any>) => void }|null} ctx
 * @param {Array} out  the course array from scrapeMarks()
 */
function storeMarks(env, ctx, out) {
  if (!env || !env.MARKS || !Array.isArray(out)) return;
  const scrapedAt = new Date().toISOString();
  const day = scrapedAt.slice(0, 10);
  const writes = Promise.all([
    env.MARKS.put("latest", JSON.stringify({ scrapedAt, courses: out })),
    env.MARKS.put(
      `snapshot:${day}`,
      JSON.stringify({ date: scrapedAt, overall: overallOf(out), marks: marksOf(out) }),
      { expirationTtl: 60 * 60 * 24 * 400 } // keep ~13 months of daily history
    ),
  ]).catch((e) => {
    if (DEBUG) console.log("KV write failed:", safeMessage(e));
  });
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(writes);
  return writes;
}

/**
 * Cron entrypoint: scrape with the Worker secrets and cache the result. Logs
 * outcomes (never credentials) and swallows errors so a flaky night doesn't
 * surface as an unhandled rejection.
 */
async function runDailySync(env) {
  if (!env || !env.MARKS) {
    if (DEBUG) console.log("Daily sync skipped: no KV (MARKS) binding.");
    return;
  }
  if (!env.TA_USERNAME || !env.TA_PASSWORD) {
    console.log("Daily sync skipped: TA_USERNAME / TA_PASSWORD secrets are not set.");
    return;
  }
  try {
    const out = await scrapeMarks(env, null); // null creds -> use the secrets
    await storeMarks(env, null, out);
    console.log(`Daily sync OK: cached ${out.length} courses.`);
  } catch (err) {
    console.log("Daily sync failed:", safeMessage(err));
  }
}

/** The mark to record for a course: live current mark, else midterm, else null. */
function displayMarkOf(c) {
  return realMark(c?.currentMark) ?? realMark(c?.midterm);
}

/** Simple average of every course's display mark, rounded to 0.1 (or null). */
function overallOf(courses) {
  const m = (courses || []).map(displayMarkOf).filter((x) => x != null);
  return m.length ? Math.round((m.reduce((a, b) => a + b, 0) / m.length) * 10) / 10 : null;
}

/** { code: mark } map for the compact daily snapshot. */
function marksOf(courses) {
  return Object.fromEntries((courses || []).map((c) => [c.code, displayMarkOf(c)]));
}

// ============================================================================
// HTML PARSING — COURSE LIST  (Step 4)
// ----------------------------------------------------------------------------
// Isolated, heavily commented and selector-driven so you can adjust it when the
// page structure changes.
//
// Strategy (nesting-proof): we drive Cloudflare's streaming HTMLRewriter in
// document order and keep a tiny bit of state:
//   * an `element` handler on <tr> marks the start/end of a course row;
//   * an `element` handler on the report <a> link extracts subject_id /
//     student_id from its href;
//   * a single `text` handler on the universal selector "*" funnels every text
//     chunk into the current row's buffer (this avoids any ambiguity about
//     whether a text handler sees text nested inside child tags).
// From the accumulated row text we then extract the course code and current
// mark with small, clearly-labelled regexes.
// ============================================================================

/**
 * @typedef {Object} CourseStub
 * @property {string|null} code
 * @property {string} name
 * @property {number|null} currentMark
 * @property {number|null} midterm   "MIDTERM MARK: NN%" shown on the list page
 * @property {string|null} subjectId
 * @property {string|null} studentId
 */

/**
 * @param {string} html  the course-list page HTML
 * @returns {Promise<CourseStub[]>}
 */
async function parseCourseList(html) {
  /** @type {CourseStub[]} */
  const courses = [];
  const seen = new Set();

  // Mutable state shared by the handlers below.
  let row = null; // { textBuf, subjectId, studentId }

  const rewriter = new HTMLRewriter()
    // Row boundaries.
    .on("tr", {
      element(el) {
        const current = { textBuf: "", subjectId: null, studentId: null };
        row = current;
        el.onEndTag(() => {
          finalizeCourseRow(current, courses, seen);
          if (row === current) row = null;
        });
      },
    })
    // The "current mark = NN%" link carries the IDs we need for the report.
    .on('a[href*="viewReport"]', {
      element(el) {
        if (!row) return;
        const href = el.getAttribute("href") || "";
        const sub = href.match(/subject_id=(\d+)/);
        const stu = href.match(/student_id=(\d+)/);
        if (sub) row.subjectId = sub[1];
        if (stu) row.studentId = stu[1];
      },
    })
    // Universal text capture, routed into the active row only.
    .on("*", {
      text(t) {
        if (row) row.textBuf += t.text;
      },
    });

  // Consuming the transformed body drives the handlers to completion.
  await rewriter.transform(new Response(html)).arrayBuffer();
  return courses;
}

/**
 * Turn one accumulated <tr> into a CourseStub (or ignore it). Kept separate so
 * the extraction rules are easy to find and tweak.
 */
function finalizeCourseRow(rowState, out, seen) {
  const text = collapseWhitespace(rowState.textBuf);
  if (!text) return;

  const code = extractCourseCode(text);
  const currentMark = extractCurrentMark(text);
  const midterm = extractMidterm(text);

  // A row is only a course if it has a report link or a recognisable code.
  if (!rowState.subjectId && !code) return;

  // Build a friendly name: row text minus the mark phrases that live in it.
  let name = text
    .replace(/current mark\s*=\s*[\d.]+\s*%/i, "")
    .replace(/midterm mark\s*:?\s*[\d.]+\s*%/i, "")
    .trim();
  name = collapseWhitespace(name).slice(0, 200);
  if (!name) name = code || "Unknown course";

  // Avoid duplicate rows (some pages repeat the link).
  const key = rowState.subjectId || code;
  if (seen.has(key)) return;
  seen.add(key);

  out.push({
    code,
    name,
    currentMark,
    midterm,
    subjectId: rowState.subjectId,
    studentId: rowState.studentId,
  });
}

/** Pull a course code like "ENG4U-01" out of arbitrary row text. */
function extractCourseCode(text) {
  const m = text.match(COURSE_CODE_RE);
  return m ? m[1] : null;
}

/** Pull the "current mark = 95.5%" number out of row text, else null. */
function extractCurrentMark(text) {
  const m = text.match(/current mark\s*=\s*([\d.]+)\s*%/i);
  return m ? realMark(parseFloat(m[1])) : null;
}

/**
 * TeachAssist shows 0% when a teacher has entered a placeholder (or nothing
 * graded yet), not a real course average. Treat 0 as "no mark" so it never
 * drags the overall average down; the last saved mark is shown instead.
 */
function realMark(n) {
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Pull the "MIDTERM MARK: 85%" number out of row text, else null. This value
 *  lives on the course-list page (a red cell), not on the report page. */
function extractMidterm(text) {
  const m = text.match(/midterm\s*mark\s*:?\s*([\d.]+)\s*%/i);
  return m ? realMark(parseFloat(m[1])) : null;
}

/**
 * Pull the calculated "Course" mark out of a viewReport.php page. The report
 * shows it as a big number in the cell immediately before a "Course" label:
 *   <td ...><div ...> 93.4%</div></td><td><div ...>Course</div></td>
 * Returns the percent (number) or null.
 */
function parseReportCourseMark(html) {
  const m = html.match(
    /([\d.]+)\s*%\s*<\/div>\s*<\/td>\s*<td>\s*<div[^>]*>\s*Course\s*<\/div>/i
  );
  return m ? realMark(parseFloat(m[1])) : null;
}

// ============================================================================
// HTML PARSING — CATEGORY BREAKDOWN  (Step 5)
// ----------------------------------------------------------------------------
// TeachAssist's viewReport.php does not always list individual assignments (for
// this account the "Assignment" table is empty). The per-strand data lives in a
// summary table whose ROWS are background-coloured by strand:
//
//   <tr bgcolor="#ffffaa"><td>Knowledge/Understanding</td>
//       <td>20%</td>      <- Weighting
//       <td>14%</td>      <- Course Weighting
//       <td>0%</td></tr>  <- Student Achievement
//   ...
//   <tr bgcolor="#cccccc"><td colspan=2>Final/Culminating</td><td>30%</td><td>0%</td></tr>
//
// The SAME colours also appear on the "Analysis/Trends" rows, but those contain
// only plot images (no "%"), so we skip any coloured row without a percent.
//
// One entry is emitted per category: { name, category, percent, weight } where
// `weight` = the Weighting column and `percent` = the Student Achievement (the
// last percent in the row). The strand colour is read off the <tr> (not a <td>).
// ============================================================================

/**
 * @typedef {Object} Evaluation
 * @property {string} name      category label, e.g. "Knowledge/Understanding"
 * @property {string} category  strand label from the row's background colour
 * @property {number} percent   student achievement for the category
 * @property {number|null} weight  the category weighting, when present
 */

/**
 * @param {string} html  a viewReport.php page
 * @returns {Promise<Evaluation[]>}
 */
async function parseEvaluations(html) {
  /** @type {Evaluation[]} */
  const evaluations = [];
  let row = null; // { category, buf } for the currently-open <tr>

  const rewriter = new HTMLRewriter()
    .on("tr", {
      element(el) {
        // The strand is identified by the ROW's background colour.
        const colour = cellColour(el);
        const current = { category: colour ? STRAND_COLOURS[colour] : null, buf: "" };
        row = current;
        el.onEndTag(() => {
          flushCategoryRow(current, evaluations);
          if (row === current) row = null;
        });
      },
    })
    // Universal text capture routed into the open row.
    .on("*", {
      text(t) {
        if (row) row.buf += t.text;
      },
    });

  await rewriter.transform(new Response(html)).arrayBuffer();
  return evaluations;
}

/**
 * Read a cell's background colour from either the legacy `bgcolor` attribute or
 * an inline `style="background:#..."`. Returns a lowercase 6-hex string or null.
 */
function cellColour(el) {
  const bg = el.getAttribute("bgcolor");
  if (bg) return normaliseHex(bg);
  const style = el.getAttribute("style");
  if (style) {
    const m = style.match(/background(?:-color)?\s*:\s*#?([0-9a-fA-F]{6})/);
    if (m) return m[1].toLowerCase();
  }
  return null;
}

/** "#FFFFAA" / "FFFFAA" -> "ffffaa"; returns null if not a 6-hex value. */
function normaliseHex(value) {
  const m = String(value).trim().replace(/^#/, "").match(/^[0-9a-fA-F]{6}$/);
  return m ? value.trim().replace(/^#/, "").toLowerCase() : null;
}

/**
 * Turn one strand-coloured summary row into a category Evaluation. Skips rows
 * that are not strand-coloured, and coloured rows with no percent (e.g. the
 * Analysis/Trends plot rows). `weight` = first percent (Weighting column);
 * `percent` = last percent (Student Achievement column).
 */
function flushCategoryRow(rowState, out) {
  if (!rowState.category) return;
  const text = collapseWhitespace(rowState.buf);
  const pcts = [...text.matchAll(/([\d.]+)\s*%/g)].map((m) => parseFloat(m[1]));
  if (!pcts.length) return; // coloured but no marks (e.g. the plot rows)
  const name = (text.split(/[\d.]+\s*%/)[0] || "").trim() || rowState.category;
  out.push({
    name,
    category: rowState.category,
    percent: pcts[pcts.length - 1],
    weight: pcts.length > 1 ? pcts[0] : null,
  });
}

// ============================================================================
// HTML PARSING — ASSIGNMENTS  (viewReport.php, K/T/C/A courses)
// ----------------------------------------------------------------------------
// Each assignment is a name cell spanning two rows, followed by one cell per
// strand coloured like the header, then a feedback row:
//
//   <tr><td rowspan="2">Freehand Drawing</td>
//       <td bgcolor="#ffffaa" ...>19 / 20 : 95% <br><font>weight=1</font></td>
//       ... <td bgcolor="#cccccc">&nbsp;</td></tr>
//   <tr><td colspan="6" bgcolor="white">feedback</td></tr>
//
// Strand cells without a "x / y" mark are blank (not assessed) and skipped.
// ============================================================================

const EXTRA_STRAND_COLOURS = { ffdddd: "Attendance and Participation" };

/**
 * @param {string} html  a viewReport.php page
 * @returns {Evaluation[]}
 */
function parseAssignments(html) {
  /** @type {Evaluation[]} */
  const out = [];
  const nameRe = /<td[^>]*rowspan=["']?2["']?[^>]*>([\s\S]*?)<\/td>/gi;
  const starts = [...html.matchAll(nameRe)];
  starts.forEach((m, i) => {
    const name = cellText(m[1]);
    const from = m.index + m[0].length;
    // Up to the next assignment; for the last one, the feedback cell below
    // ends the row (a nested mark box has its own </table>, so don't stop there).
    const to = i + 1 < starts.length ? starts[i + 1].index : html.length;
    const block = html.slice(from, to);
    // The mark row runs up to the feedback cell (colspan). Each mark may sit
    // in its own nested <table>, so don't stop at the first </tr>.
    const fbAt = block.search(/<td[^>]*colspan/i);
    const markRow = decodeEntities(fbAt < 0 ? block : block.slice(0, fbAt));
    const rest = fbAt < 0 ? "" : block.slice(fbAt);

    // Walk the row in order: each strand colour (bgcolor) sets the category
    // for the "x / y" marks after it; the text up to the next mark holds that
    // mark's "weight=N" or "no weight".
    const strands = [];
    const tokens = [...markRow.matchAll(/bgcolor=["']?#?([0-9a-fA-F]{6})|(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/g)];
    let colour = null;
    tokens.forEach((t, k) => {
      if (t[1]) {
        const hex = normaliseHex(t[1]);
        if (hex && (STRAND_COLOURS[hex] || EXTRA_STRAND_COLOURS[hex])) colour = hex;
        return;
      }
      const got = parseFloat(t[2]);
      const max = parseFloat(t[3]);
      if (!(max > 0)) return;
      const next = tokens.slice(k + 1).find((u) => u[2]);
      const after = cellText(markRow.slice(t.index + t[0].length, next ? next.index : undefined));
      const wm = after.match(/weight\s*=\s*([\d.]+)/i);
      strands.push({
        category: (colour && (STRAND_COLOURS[colour] || EXTRA_STRAND_COLOURS[colour])) || "Other",
        percent: round1((got / max) * 100),
        // TeachAssist prints "no weight" for work that doesn't count (0).
        weight: /no\s*weight/i.test(after) ? 0 : wm ? parseFloat(wm[1]) : 1,
        mark: got,
        outOf: max,
      });
    });
    if (!name || !strands.length) return;

    const total = strands.reduce((a, s) => a + s.weight, 0);
    const percent = total > 0
      ? strands.reduce((a, s) => a + s.percent * s.weight, 0) / total
      : strands.reduce((a, s) => a + s.percent, 0) / strands.length;
    const fb = rest.match(/<td[^>]*colspan[^>]*>([\s\S]*?)<\/td>/i);
    const feedback = fb ? cellText(fb[1]) : "";
    const same = strands.every((s) => s.mark === strands[0].mark && s.outOf === strands[0].outOf);
    out.push({
      name,
      category: strands.length === 1 ? strands[0].category : strands.map((s) => s.category[0]).join("/"),
      percent: round1(percent),
      weight: total,
      ...(same ? { mark: strands[0].mark, outOf: strands[0].outOf } : {}),
      strands,
      ...(feedback ? { feedback } : {}),
    });
  });
  return out;
}

// ============================================================================
// HTML PARSING — OVERALL EXPECTATION TASKS  (viewReportOE.php)
// ----------------------------------------------------------------------------
// OE courses list one row per task per expectation under "Assessment Tasks":
//
//   <tr><td><a name="Quest # 1"></a> Quest # 1</a></td>
//       <td>C2.</td> <td>24</td><td>/&nbsp;24</td> <td>2</td> <td>feedback</td></tr>
//
// Rows for the same task are merged into one Evaluation (one strand per
// expectation). Rows with a blank mark are not graded yet and are skipped.
//
// Some tasks are marked with an achievement LEVEL instead of a score. Those
// rows have no "/ out of" cell, so the weight sits one cell earlier:
//
//   <tr><td>Active Living Month #1</td><td>A1.</td>
//       <td colspan="2">4 +</td> <td>10</td> <td>feedback</td></tr>
//
// The level becomes the middle of its Ontario percentage range (4+ = 97.5).
// ============================================================================

/** Middle of each Ontario achievement-level range (4+ is 95–100 → 97.5). */
const LEVEL_PERCENT = {
  "4++": 100, "4+": 97.5, "4": 90.5, "4-": 83,
  "3+": 78, "3": 74.5, "3-": 71,
  "2+": 68, "2": 64.5, "2-": 61,
  "1+": 58, "1": 54.5, "1-": 51,
  "R": 40,
};

/** "4 +" / "3−" / "R" → "4+" / "3-" / "R"; anything else → "". */
function levelOf(text) {
  const m = String(text).replace(/[−–—]/g, "-").replace(/\s+/g, "").toUpperCase()
    .match(/^(R|[1-4](?:\+\+|\+|-)?)$/);
  return m && m[1] in LEVEL_PERCENT ? m[1] : "";
}

/**
 * @param {string} html  a viewReportOE.php page
 * @returns {Evaluation[]}
 */
function parseOEEvaluations(html) {
  const start = html.search(/<h2>\s*Assessment Tasks\s*<\/h2>/i);
  if (start < 0) return [];
  const end = html.indexOf("</table>", start);
  const section = html.slice(start, end < 0 ? undefined : end);

  /** @type {Map<string, {name: string, weight: number, feedback: string, strands: any[]}>} */
  const tasks = new Map();
  for (const tr of section.match(/<tr[\s\S]*?<\/tr>/gi) || []) {
    const cells = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => cellText(m[1]));
    if (cells.length < 4) continue; // header row (<th>) or malformed
    const [name, expectation, markText] = cells;
    if (!name) continue;
    const category = expectation.replace(/\.$/, "");

    let strand;
    let rest; // [weight, feedback] cells after the mark
    if (cells[3].startsWith("/")) {
      // Score row: mark · "/ out of" · weight · feedback
      const got = parseFloat(markText);
      const max = parseFloat(cells[3].replace(/^\//, ""));
      if (!Number.isFinite(got) || !(max > 0)) continue; // not marked yet
      rest = cells.slice(4);
      strand = { category, percent: round1((got / max) * 100), mark: got, outOf: max };
    } else {
      // Level row: mark · weight · feedback (a blank "out of" cell is skipped).
      const level = levelOf(markText);
      if (!level) continue; // not marked yet
      rest = cells[3] === "" ? cells.slice(4) : cells.slice(3);
      strand = { category, percent: LEVEL_PERCENT[level], level };
    }
    const weight = parseFloat(rest[0]) || 0;
    const feedback = rest[1] || "";

    let t = tasks.get(name);
    if (!t) tasks.set(name, (t = { name, weight: 0, feedback: "", strands: [] }));
    t.weight += weight;
    if (feedback && !t.feedback) t.feedback = feedback;
    t.strands.push({ ...strand, weight });
  }

  return [...tasks.values()].map((t) => {
    const s = t.strands;
    const scored = s.every((x) => x.outOf > 0);
    const got = scored ? s.reduce((a, x) => a + x.mark, 0) : 0;
    const max = scored ? s.reduce((a, x) => a + x.outOf, 0) : 0;
    // Scores: total marks / total out of. Levels: weighted average of strands.
    const percent = scored
      ? (got / max) * 100
      : t.weight > 0
        ? s.reduce((a, x) => a + x.percent * x.weight, 0) / t.weight
        : s.reduce((a, x) => a + x.percent, 0) / s.length;
    const level = s.every((x) => x.level && x.level === s[0].level) ? s[0].level : "";
    return {
      name: t.name,
      category: s.map((x) => x.category).join(", "),
      percent: round1(percent),
      weight: t.weight,
      ...(scored ? { mark: got, outOf: max } : {}),
      ...(level ? { level } : {}),
      strands: s,
      ...(t.feedback ? { feedback: t.feedback } : {}),
    };
  });
}

/** Strip tags, decode entities and collapse whitespace in one table cell. */
function cellText(html) {
  return collapseWhitespace(decodeEntities(html.replace(/<[^>]*>/g, " "))).trim();
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

// ============================================================================
// SHARED HELPERS
// ============================================================================

/**
 * Decode the handful of HTML entities TeachAssist actually emits. HTMLRewriter
 * hands text back RAW (un-decoded), so without this "&nbsp;" / "&amp;" leak
 * into course names. Numeric entities are handled for safety.
 */
function decodeEntities(s) {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#0*39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => codePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => codePoint(parseInt(d, 10)));
}

function codePoint(n) {
  try {
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
  } catch {
    return "";
  }
}

/** Decode entities, then collapse all whitespace (incl. NBSP) and trim. */
function collapseWhitespace(s) {
  return decodeEntities(s).replace(/\s+/g, " ").trim();
}

/** Build the CORS headers (locked to the single dashboard origin). */
function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": DASHBOARD_ORIGIN,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": `Content-Type, Authorization, ${API_KEY_HEADER}`,
    "Access-Control-Expose-Headers": "X-TeachAssist-Session, X-TeachAssist-Cred",
    "Cache-Control": "no-store",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

/** JSON response helper that always carries the CORS headers. */
function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...corsHeaders(),
      ...extraHeaders,
    },
  });
}

/** Plain-text response helper (used by the debug=courses/report modes). */
function text(body, status = 200) {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...corsHeaders() },
  });
}

/**
 * Return an error message that is safe to send to the client: never leak the
 * password even if it somehow appears in an error string.
 */
function safeMessage(err) {
  let msg = (err && err.message) || String(err) || "Unknown error";
  // Defensive: strip anything that looks like our form fields' values.
  msg = msg.replace(/password=[^&\s]*/gi, "password=***");
  return msg;
}

/** Constant-time string comparison for the API key check. */
function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Named exports for local testing. Cloudflare Workers only invokes the
// `default` export, so exposing these helpers is harmless in production.
export {
  parseCourseList,
  parseEvaluations,
  parseOEEvaluations,
  parseAssignments,
  extractCourseCode,
  extractCurrentMark,
  storeMarks,
  overallOf,
  marksOf,
};
