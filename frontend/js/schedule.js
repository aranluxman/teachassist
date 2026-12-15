// ============================================================================
// Class Schedule — the sheet behind the header's schedule button.
// ----------------------------------------------------------------------------
// One tinted glass card per class, in period order: course code, name, class
// time and room, with the current mark in a pill. Two glass capsules sit at
// the bottom: Add to Calendar (each class as a Google Calendar event that
// repeats on weekdays) and Manage Courses (rename a course, fix its room
// or its start/end time). Times come from js/class-times.js.
// ============================================================================

import { closeSheet, courseLabel, courseSubtitle, courseTitle, el, escapeHtml, openSheet } from "./courses.js";
import { GLYPHS, glassButton, pct } from "./ui-kit.js";
import { fullCode, scheduleOf, subjectStyle } from "./subjects.js";
import { courseName, roomLabel } from "./course-names.js";
import { displayMark, loginScope } from "./ta-client.js";
import { mySchool } from "./schools.js";
import {
  DEFAULT_BELL_TIMES,
  classTime,
  courseOverride,
  fmtClock,
  googleCalendarUrl,
  parseClock,
  periodNumber,
  periodTimes,
  saveCourseOverride,
  toInputTime,
} from "./class-times.js";

/**
 * How the day is split: as many periods as the timetable uses (at least 4),
 * and which one is lunch when TeachAssist lists it as a course ("LUNCH-4").
 */
function dayLayout(courses) {
  const periods = courses.map((c) => ({ n: periodNumber(scheduleOf(c).period), lunch: /^\s*LUNCH/i.test(courseLabel(c)) }));
  return {
    count: Math.max(4, ...periods.map((p) => p.n)),
    lunch: periods.find((p) => p.lunch && p.n)?.n || 0,
  };
}

/** Every class with its period, room, time and display name: period 1, 2, 3… */
export function scheduleRows(courses, bellTimes) {
  const layout = dayLayout(courses);
  return courses
    .map((c) => {
      const info = scheduleOf(c);
      const code = fullCode(c);
      // Short name ("Science"), or the one picked in Manage Courses.
      const name = courseTitle(c);
      return { c, code, name, ...info, n: periodNumber(info.period), time: classTime(code, info.period, bellTimes, layout) };
    })
    .sort((a, b) => (a.n || 99) - (b.n || 99) || (a.time?.start ?? 9999) - (b.time?.start ?? 9999) || a.code.localeCompare(b.code));
}

const timeText = (t) => (t ? `${fmtClock(t.start)} – ${fmtClock(t.end)}` : "");

/** Today's classes in order: [{ code, name, start, time }] (start as "8:30 AM"). */
export async function todaysClasses(courses) {
  const school = await mySchool().catch(() => null);
  return scheduleRows(courses, school?.bellTimes || DEFAULT_BELL_TIMES)
    .filter((r) => !/^\s*LUNCH/i.test(r.code))
    .map((r) => ({ code: r.code, name: r.name, start: r.time ? fmtClock(r.time.start) : "", time: timeText(r.time) }));
}
// "94%" rather than "94.0%" in the small pill, like the iOS widgets.
const pill = (mark) => pct(mark).replace(/\.0(?=<small>)/, "");

/** The Class Schedule sheet. `onEdit` runs after Manage Courses changed something. */
export async function openSchedule(courses, { onEdit } = {}) {
  const scope = loginScope(), from = location.hash;
  const school = await mySchool().catch(() => null);
  if (scope !== loginScope() || from !== location.hash) return;
  const bellTimes = school?.bellTimes || DEFAULT_BELL_TIMES;
  const rows = scheduleRows(courses, bellTimes);

  const body = el(`<div class="sched"><div class="sched-list"></div></div>`);
  const list = body.querySelector(".sched-list");
  rows.forEach(({ c, code, name, room, time, n }, i) => {
    const s = subjectStyle(c.code);
    const mark = displayMark(c);
    // Timetable details are useful even before the first mark is posted.
    const opens = !/^LUNCH/i.test(code);
    const card = el(`
      <button type="button" class="sched-card" ${opens ? "" : "disabled"} style="--tint:${s.tint};--b-from:${s.from};--b-to:${s.to}">
        <span class="sched-icon" aria-hidden="true">${s.icon}</span>
        <span class="sched-main">
          <b>${escapeHtml(code)}</b>
          <small>${n ? `<span class="sched-period" aria-label="Period ${n}">P${n}</span>` : ""}${escapeHtml(name || "")}</small>
          <span class="sched-meta">
            ${time ? `<em>${GLYPHS.clock}${escapeHtml(timeText(time))}</em>` : `<em class="sched-missing">${GLYPHS.clock}Add a time</em>`}
            ${room ? `<em>${GLYPHS.pin}${escapeHtml(roomLabel(room))}</em>` : ""}
          </span>
        </span>
        ${mark != null ? `<span class="sched-mark private-mark">${pill(mark)}</span>` : ""}
        ${opens ? `<span class="g-chev">${GLYPHS.chevron}</span>` : ""}
      </button>`);
    card.style.setProperty("--m-i", String(i));
    card.addEventListener("click", () => {
      if (!opens) return;
      closeSheet();
      window.AppNav.toDetail(c);
    });
    list.appendChild(card);
  });
  if (!rows.length) list.appendChild(el(`<p class="g-empty-note">No classes on your timetable yet.</p>`));

  if (rows.some((r) => r.time?.estimated)) {
    body.appendChild(
      el(`<p class="sched-note">${GLYPHS.clock}<span>Times are estimated from ${school ? `${escapeHtml(school.name)}’s` : "typical YRDSB"} bell times. Fix any of them in Manage Courses.</span></p>`),
    );
  }

  const actions = el(`
    <div class="sched-actions">
      <button type="button" class="sched-action" data-calendar>${GLYPHS.calendar}<span>Add to Calendar</span></button>
      <button type="button" class="sched-action" data-manage>${GLYPHS.sliders}<span>Manage Courses</span></button>
    </div>`);
  if (rows.length) body.appendChild(actions);
  const message = el('<p class="sched-note" role="status" hidden></p>');
  body.append(message);

  const { sheet } = openSheet("Class Schedule", body, {
    className: "sheet-tall sheet-glass sheet-sched",
    left: glassButton("close", "Close", "data-close"),
    right: rows.length ? glassButton("share", "Share schedule", "data-share") : "",
  });
  const back = () => openSchedule(courses, { onEdit });
  const manage = (index) => openManageCourses(courses, bellTimes, back, onEdit, index);
  actions.querySelector("[data-calendar]").addEventListener("click", () => openAddToCalendar(rows, back, manage));
  actions.querySelector("[data-manage]").addEventListener("click", () => manage());

  const share = sheet.querySelector("[data-share]");
  share?.addEventListener("click", async () => {
    message.hidden = true;
    const text = rows.map(({ code, name, room, time }) => [timeText(time), code, name, roomLabel(room)].filter(Boolean).join(" · ")).join("\n");
    const shareText = `My class schedule\n${text}`;
    try {
      if (navigator.share) await navigator.share({ title: "Class Schedule", text: shareText });
      else {
        await navigator.clipboard.writeText(shareText);
        share.classList.add("g-done");
        message.textContent = "Schedule copied to your clipboard.";
        message.hidden = false;
      }
    } catch (err) {
      if (err?.name === "AbortError") return;
      message.textContent = "Couldn’t share your schedule. Check browser permissions and try again.";
      message.hidden = false;
    }
  });
}

/** Add to Calendar: one Google Calendar event per class, repeating Mon–Fri. */
function openAddToCalendar(rows, back, manage) {
  const body = el(`<div class="sched"><div class="sched-list" role="list"></div></div>`);
  const list = body.querySelector(".sched-list");
  rows.forEach(({ c, code, name, room, term, period, time }, i) => {
    const s = subjectStyle(c.code);
    const url = time
      ? googleCalendarUrl({
          title: `${name || courseTitle(c)} (${code})`,
          room: roomLabel(room),
          details: [period && `Period ${period.replace(/\D/g, "")}`, "Added from TeachAssist Dashboard"].filter(Boolean).join(" · "),
          start: time.start,
          end: time.end,
          term,
        })
      : "";
    const row = el(`
      <div class="sched-card sched-cal" role="listitem" style="--tint:${s.tint};--b-from:${s.from};--b-to:${s.to}">
        <span class="sched-icon" aria-hidden="true">${s.icon}</span>
        <span class="sched-main">
          <b>${escapeHtml(code)}</b>
          <span class="sched-meta"><em>${GLYPHS.clock}${time ? escapeHtml(timeText(time)) : "No time set"}</em></span>
        </span>
        ${
          url
            ? `<a class="sched-add" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" aria-label="Open ${escapeHtml(code)} in Google Calendar">Open</a>`
            : time ? `<span>No weekdays in term</span>` : `<button type="button" class="sched-add" data-fix aria-label="Set time for ${escapeHtml(code)}">Set time</button>`
        }
      </div>`);
    row.style.setProperty("--m-i", String(i));
    row.querySelector("[data-fix]")?.addEventListener("click", () => manage(i));
    list.appendChild(row);
  });
  body.insertBefore(
    el(`<p class="sched-note sched-note-top">${GLYPHS.calendar}<span>Open a class to send its name, code, room and times to Google Calendar. Check the dates and tap Save there. Classes repeat on weekdays, including holidays and PA days. Missing term dates are estimated.</span></p>`),
    list,
  );
  openSheet("Add to Calendar", body, {
    className: "sheet-tall sheet-glass sheet-sched",
    left: glassButton("back", "Back to schedule", "data-back"),
  }).sheet.querySelector("[data-back]").addEventListener("click", back);
}

/** Manage Courses: rename a course, fix its room, start and end time. */
function openManageCourses(courses, bellTimes, back, onEdit, focusIndex) {
  let changed = false;
  const layout = dayLayout(courses);
  const body = el(`<div class="sched manage-list"></div>`);
  scheduleRows(courses, bellTimes).forEach(({ c, code, period }, i) => {
    const s = subjectStyle(c.code);
    const o = courseOverride(code);
    const n = periodNumber(period);
    const est = n ? periodTimes(bellTimes, layout)[n - 1] : null;
    const defaults = {
      name: courseName(courseLabel(c)) || courseSubtitle(c).split(",")[0] || "",
      room: String(c.room || "").replace(/^(rm\.?|room)\s*/i, "") || "",
    };
    const id = `mc-${i}`;
    const card = el(`
      <section class="manage-card" style="--tint:${s.tint};--b-from:${s.from};--b-to:${s.to}" aria-labelledby="${id}">
        <header>
          <span class="sched-icon" aria-hidden="true">${s.icon}</span>
          <b id="${id}">${escapeHtml(code)}</b>
          ${period ? `<span class="manage-period">${escapeHtml(period)}</span>` : ""}
          <button type="button" class="manage-reset" ${Object.keys(o).length ? "" : "hidden"}>Reset</button>
        </header>
        <label class="manage-field manage-wide"><span>Name</span><input data-k="name" type="text" maxlength="60" autocomplete="off" placeholder="${escapeHtml(defaults.name || "Course name")}" value="${escapeHtml(o.name || "")}"></label>
        <label class="manage-field manage-wide"><span>Room</span><input data-k="room" type="text" maxlength="20" autocomplete="off" placeholder="${escapeHtml(defaults.room || "e.g. 302")}" value="${escapeHtml(o.room || "")}"></label>
        <label class="manage-field"><span>Starts</span><input data-k="start" type="time" step="60" value="${escapeHtml(o.start || (est ? toInputTime(est.start) : ""))}"></label>
        <label class="manage-field"><span>Ends</span><input data-k="end" type="time" step="60" value="${escapeHtml(o.end || (est ? toInputTime(est.end) : ""))}"></label>
      </section>`);
    card.style.setProperty("--m-i", String(i));
    const reset = card.querySelector(".manage-reset");
    const status = el('<p class="manage-wide" role="alert" hidden></p>');
    card.append(status);
    const starts = card.querySelector("[data-k=start]");
    const ends = card.querySelector("[data-k=end]");
    const save = (patch) => {
      const ok = saveCourseOverride(code, patch);
      status.hidden = ok;
      if (!ok) {
        status.textContent = "Couldn’t save this change. Check available browser storage.";
        return false;
      }
      changed = true;
      reset.hidden = !Object.keys(courseOverride(code)).length;
      return true;
    };
    card.querySelectorAll("input").forEach((input) =>
      input.addEventListener("input", () => {
        if (input === starts || input === ends) {
          const start = parseClock(starts.value) ?? est?.start;
          const end = parseClock(ends.value) ?? est?.end;
          if (start != null && end != null && start >= end) {
            status.hidden = false;
            status.textContent = "End time must be after start time. Times have not been saved.";
            return;
          }
          save({ start: starts.value, end: ends.value });
        } else save({ [input.dataset.k]: input.value.trim() });
      }),
    );
    reset.addEventListener("click", () => {
      if (!save({ name: "", room: "", start: "", end: "" })) return;
      card.querySelectorAll("input[type=text]").forEach((x) => (x.value = ""));
      card.querySelector("[data-k=start]").value = est ? toInputTime(est.start) : "";
      card.querySelector("[data-k=end]").value = est ? toInputTime(est.end) : "";
      reset.hidden = true;
    });
    body.appendChild(card);
  });
  body.appendChild(el(`<p class="sched-note">${GLYPHS.lock}<span>Changes stay on this device. Your marks and TeachAssist itself are never edited.</span></p>`));
  openSheet("Manage Courses", body, {
    className: "sheet-tall sheet-glass sheet-sched",
    left: glassButton("back", "Back to schedule", "data-back"),
    onClose: () => changed && onEdit?.(),
  }).sheet.querySelector("[data-back]").addEventListener("click", back);
  if (Number.isInteger(focusIndex)) body.querySelectorAll("[data-k=start]")[focusIndex]?.focus();
}
