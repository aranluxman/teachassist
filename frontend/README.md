# TeachAssist Dashboard (frontend)

A clean, mobile-first dashboard for **YRDSB TeachAssist** marks, built as
**static frontend files with a bundled Pages sign-in service** — no framework
or deployment build command needed. The checked-in `_worker.js` signs into
`ta.yrdsb.ca` on the server and returns each student’s own marks as JSON. Its
source and rebuild command live in [`../worker`](../worker).

## Two ways to use it

1. **Live** — sign in with your YRDSB student number + password. The
   credentials are POSTed to the configured sign-in service, which scrapes TeachAssist
   and returns your courses and evaluations.
2. **Demo** — tap **Explore the demo** on the sign-in screen. A complete,
   bundled Grade 9 TeachAssist snapshot loads instantly: 8 courses with every
   assignment-level evaluation, weighted by Ontario's achievement categories
   (Knowledge/Understanding, Thinking, Communication, Application,
   Final/Culminating). No network or login needed.

## Screens

- **Courses** — a glass header (class schedule · TeachAssist · recent
  updates), a swipeable gradient gauge of the overall average (with Ontario
  level and letter grade) and its average over time, and pill-shaped course
  rows with a subject icon, the real course name and the mark.
- **Class Schedule** — a Liquid Glass sheet with one subject-tinted card per
  class in period order (P1, P2, P3…): code, name, class time (estimated from your school's bell times),
  room and the current mark. **Add to Calendar** adds each class to Google
  Calendar, repeating every school day; **Manage Courses** lets you rename a
  course and fix its room or start/end time (saved on this device).
- **Course detail** — swipeable mark gauge / grade progression / course info
  (period, room, term dates, midterm and final), an **Evaluations** list with
  round K/U · T · C · A · F badges that open a glass sheet with glowing strand bars
  and how much each one moved your average, a **Breakdown** tab of weighted
  per-category glass tiles (same style as the evaluation sheet), and a Teacher card.
  Open an evaluation and tap **Upload test/quiz** to attach photos of the marked
  paper. Open that evaluation again to review or remove its pages. Photos stay in
  this browser, scoped to the student and evaluation. Shared-computer uploads only
  last while the page is open.
- **Guidance** includes school tools and a map, exam calculator, volunteer
  log, GPA estimate, resources, notes, calendar and optional Gemini assistant.
- **Dreams** includes career plans, course targets and personal goals.
- **Settings** includes appearance, accessibility, notifications, privacy,
  grade export, device sign-in, sign-out and account data deletion.
- **Profile** — editable name, school, photo and cover; customizable quick actions, volunteer log, exam calculator, and student ID reference.

## URLs

Every screen has its own address, so refresh, Back and bookmarks work:
`app.html#courses`, `#course/MTH1W`, `#guidance`, `#guidance/map`,
`#guidance/volunteer`, `#guidance/notes`, `#guidance/calendar`,
`#guidance/assistant`, `#dreams`, `#settings`, `#profile`.

## School data

`data/schools.json` is built from YRDSB's public
[school profiles](https://www2.yrdsb.ca/school-profiles) and geocoded with
OpenStreetMap. Rebuild it (about once a year) with:

```bash
node worker/scripts/build-schools.mjs
```

## Run locally

ES modules require HTTP (not `file://`). For demo/UI work, serve the folder with any static server:

```bash
# from this frontend/ directory
python3 -m http.server 8080
# then open http://localhost:8080/
```

For local student sign-in, run `npx wrangler pages dev ../frontend` from `worker/`
instead of the static server. Live sign-in needs network access to TeachAssist;
regression tests simulate that upstream.

## Deploy on Cloudflare Pages

- **Build command:** *(leave empty)*
- **Build output directory:** `frontend`

## Structure

```
frontend/
  index.html          sign in (live) or enter demo mode
  app.html            main shell (tab bar + screens)
  css/style.css       base design tokens and strand colours
  css/v6.css          base look + the ten colour themes
  css/ui.css          iOS 26-style components: cards, pills, icon tiles, buttons
  css/glass.css       Liquid Glass material for navigation (loaded last)
  js/glass.js         glass header, light, press ripples, tab/toggle lens
  js/theme.js         appearance × colour choice, saved per device
  js/ui-kit.js        glass buttons, headers, gauge, pager dots, segmented bars
  js/subjects.js      subject icons/colours, period/room/term from a course
  js/config.js        Worker URL, icon colours, default links
  js/ta-client.js     auth + live data + demo mode + local snapshots
  js/demo-data.js     bundled TeachAssist snapshot (8 courses, all evaluations)
  js/courses.js       course list, overall gauge, schedule + updates sheets, shared helpers
  js/course-detail.js gauge/chart/info pager, evaluations + sheet, strand breakdown
  js/guidance.js      YRDSB / Ontario guidance resources
  js/assistant.js     assistant chat screen (composer, messages, quick calculator)
  js/assistant-chat.js conversation engine: follow-ups, clarifications, AI hand-off
  js/assistant-session.js session-only, per-account chat storage
  css/v5.css          chat layout and compact phone layout (loaded last)
  js/links.js         Student Tools links (stored locally, editable)
  js/settings.js      account, data refresh, themes, Worker connection
```

## Colour & contrast

Every colour theme's accent, in both dark and light, keeps at least **4.5:1**
contrast as text on cards (checked in `test/frontend-static.test.mjs`), and the Ontario achievement-strand colours (yellow, green,
periwinkle, orange, grey — the same families TeachAssist uses on its report
pages) each ship in a text-safe shade plus a tint for pills and bars, in both
light and dark themes.


## Validation

Use Node 22. Run `npm test` at the repository root for browser, grade math,
backup and session tests. ChromeDriver and GeckoDriver run the browser checks
against a loopback server with synthetic responses. The PostgreSQL test uses
a temporary database when the server tools are installed. Look for skipped
checks in the test output. Run `npm ci --prefix worker` and
`npm --prefix worker test` for the simulated Worker and bundle checks.

### Phone layout

`css/mobile.css` loads after the shared design system. Below 768px, the dashboard uses a compact average and dream summary, full-width course cards with wrapping names, 44px or larger controls, and bottom navigation padded for the phone home indicator. Inputs use 16px text to avoid iOS focus zoom. Course overview panels have Grade / Trend / Info buttons as well as swipe navigation. Forms, evaluation rows, and sheets adapt to narrow screens; sheets use the dynamic viewport height for the onscreen keyboard.


## Student sign-in and tools (v4.1)

The home page accepts a student number and password. The sign-in service runs on
this website’s own origin. The normal saved login is a server-sealed credential.

On a personal device, **Settings → Account & data → Device sign-in** lets
students add passkey protection on browsers and authenticators that support
WebAuthn PRF. The OS may use Touch ID, Face ID or another verification method.
The passkey unlocks the saved login, and students can still use their school
password. Device sign-in protects the saved login. Cached marks and assessment
photos continue to use browser storage.

Every live request posts the current student's credentials. The frontend no
longer reads the shared owner `/api/cached` endpoint. Student POSTs do not write
to the owner cache, and malformed requests never fall back to owner credentials.
The server issues one-hour tokens for backup and assistant requests. The
browser never needs the signing key. The Pages entry point excludes owner
GET, cache and debug routes.

- Grade history records up to 60 snapshots per account and server on this device,
  including intraday changes. The chart follows currently displayed courses and
  honors Hide grades. Legacy unscoped snapshots are not imported because their
  account cannot be established.
- Profile, quick-action visibility, volunteer entries, appointments, and
  notification preferences are separate for each account and demo mode. They do
  not sync across devices. Uploaded profile/cover images accept PNG/JPEG/WebP up
  to 750 KB each. Student ID is a personal reference, not an official credential.
- Teacher search searches teacher names supplied with courses. The current live
  parser may not return teacher details; students can add/remove personal teacher
  contacts on this device. These are labeled as personal contacts, not an official
  staff directory. The bundled demo includes sample teachers.
- Volunteer hours are a personal log; school approval is separate. The exam
  calculator supports required exam marks and projected final grades.
- Calendar events share the notes backup. Notifications check for upcoming
  deadlines while the app is open. These reminders do not book appointments.
- Mark checks run every five minutes while the page is visible. In-page alerts
  work without permission. Device notifications require browser permission and
  may require home-screen installation on phones. The service worker supports notifications and caches static app
  assets. It does not cache API requests or check marks while the app is closed. Failed requests do not generate “no change” notifications.
### Ask AI — study assistant (optional, Google Gemini)

Guidance → **Ask AI** (`#guidance/assistant`) answers school questions (concepts,
homework guidance, essays, French, study plans, courses, careers) through
`POST /api/chat` (`worker/src/chat.js`, model `gemini-3.5-flash-lite`, then
`gemini-3.8-flash` if a model is unavailable; set `GEMINI_MODEL` to override).

The assistant sends the latest question and up to 11 previous messages from
this visit, plus up to three images on the current question. Grade sharing
requires a separate choice each visit. It includes course codes, marks and
up to 15 recent assessments per course. Changing this setting clears the
conversation context sent with future messages. A local history of up to
40 messages excludes image data.

The Worker applies a 30-question daily limit in Toronto time. Verify the
provider's current age restrictions, data use, retention and applicable
school permissions before enabling the service for students. Keep credentials
and personal data out of chat and screenshots.

Setup in Cloudflare Pages → the project → Settings:
1. **Variables and secrets:** add secret `GEMINI_API_KEY` (from
   https://aistudio.google.com/apikey; never commit it). Optional: `GEMINI_MODEL`.
2. **Bindings → KV namespace:** `CHAT_LIMITS` (already used for sign-in limits)
   keeps the daily count across server instances.
3. Redeploy. `GET /api/status` returns `"assistant": true` when it's ready.

### Publishing the sign-in fix

Deploy `frontend/` through the existing Cloudflare Pages Git integration. Pages
recognizes its bundled `_worker.js` automatically; `_routes.json` sends `/api/*`
requests to it and serves the rest as static assets. Frontend and sign-in backend
deploy together. Configure a server-side `VAULT_SECRET` (or the existing
`API_KEY` fallback) before enabling student sign-in. The dashboard rejects
responses without a sealed login and clears legacy plaintext passwords on boot.
No student password or owner school credentials belong in the Pages settings.

The browser uses its own origin and discards legacy custom server addresses
and API keys. The Pages Worker handles student marks, saved marks, sign-out,
backups, notes, the optional assistant and a health check. See the
[Worker configuration](../worker/README.md#pages-settings-secrets-and-cloud-saving-supabase)
for the stable account key, session signing, Supabase and KV settings. Keep
production credentials out of untrusted preview builds.

After changing backend source, run `npm --prefix worker run build:pages` and
commit `frontend/_worker.js`. `npm --prefix worker test` checks the bundle matches
its source and exercises both production and preview sign-in with two simulated
students and no secrets. Root tests and browser checks cover connection migration,
invalid-password recovery, and account isolation. Real school login must still
be checked on the published site; no real school credentials are in these tests.
