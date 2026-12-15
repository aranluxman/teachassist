# TeachAssist Dashboard review

This review covers the student app, Pages Worker, SQL installers and client backup flow. The repository has no separate teacher dashboard. Browser tests use synthetic records on a local server. No production data migration is part of this change.

## Findings and fixes

| Area | What changed | What to check before release |
| --- | --- | --- |
| Marks and navigation | Failed refreshes preserve readable cards. Saved, current, estimated and midterm marks have separate labels. Course links retain sections and repeat enrollments have separate histories. Blank achievement cells no longer turn into grades. | Compare a category report, a task report and a repeated course with authorized examples. |
| Sign-in and access | The client clears legacy plaintext passwords and requires a sealed login. Session checks include the login ID. Shared sessions, late requests, uploads and cloud retries follow the active account. Requests have size limits. | Verify the Pages secret bindings and sign-out propagation. A legacy user may need to sign in again. |
| Student privacy | Grade sharing in Ask AI starts off each visit. Changing it restarts the context sent to Gemini. Deletion scripts cover marks, notes, notebooks and calendar. New deletion markers drop note contents. | Check retention and consent, including overseas processing. Existing deleted content in historical backups needs a separate retention review. |
| Performance and reliability | Secondary screens load on demand. The dashboard imports 31 modules initially, down from 48 at base commit 0c2c50f. Their uncompressed source totals about 304 KB, down from 523 KB. Static cache recovery excludes API responses. | These figures describe JavaScript imports only. Measure load time on school networks. Optional pages need an online visit before offline use. |
| Mobile and browsers | The dashboard reserves space for navigation. Schedule time editing, refresh recovery, profile forms and calendar links have browser coverage. | Test installed mode on real iOS and Android phones, including the keyboard, safe areas, passkeys and notification permissions. |
| Accessibility and search | Gauge contrast, accessible names, keyboard navigation, focus return and the hidden grade display received fixes. The private dashboard has a description and stays out of indexing. | Check VoiceOver or TalkBack and zoom. The automated checks cover selected views and themes. |
| Maintenance | Tests cover the Pages bundle, browser flows, grade calculations and repeatable SQL installs. Setup documentation now describes separate server keys and account data. | The old links module is outside the app import graph. Confirm whether to retire it before deleting it. |

## Grade assumptions

A live 90% term result worth 70% plus a 60% final worth 30% gives an 81% estimate. An official current course mark takes priority. A bare course or category zero follows the existing placeholder convention. A scored 0 out of 10 on an assignment counts toward the estimate. Individual task estimates use available strand weights. A teacher's exact category rules can differ. The GPA conversion is for planning only.

## Verification and release

1. Run `npm test` at the repository root with Node 22, matching Chrome and Firefox drivers, and PostgreSQL server tools. Check the skipped count. On a Mac with Safari WebDriver enabled, run `TA_TEST_SAFARI=1 node --test test/browser.test.mjs`.
2. Run `npm ci --prefix worker`, `npm --prefix worker test` and `npm --prefix worker audit --audit-level=high`. The Worker suite checks the generated Pages bundle against source.
3. Keep production secrets separate from preview builds. Verify the server-only Supabase service key, stable account key, session and vault secrets, and KV binding. KV cancellation depends on connectivity and propagation. The encrypted login remains sensitive. Device unlock does not encrypt local marks and photos.
4. Compare the deployed database definitions with the SQL changes before applying any migration. Keep grants server-only. Test backup, recovery and deletion with two disposable accounts in isolation. Signing back in or syncing another device can create a new backup.
5. Check the school sign-in flow and obtain the appropriate school and privacy review before wider use. Verify provider terms for minors before enabling Gemini. The browser tests simulate upstream services and do not submit records to the school, Google or a live database.
