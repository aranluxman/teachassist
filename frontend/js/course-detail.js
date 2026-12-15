// ============================================================================
// Course detail — swipeable gauge / progression / info pages + Evaluations and
// Breakdown tabs.
// ----------------------------------------------------------------------------
// Each evaluation row carries its Ontario achievement category as a round
// letter badge (K/U, T, C, A, F) with its weight and mark; tapping it opens a
// sheet with the strand bars and how much it moved the average. The Breakdown
// tab aggregates a weighted average per category as segmented bars.
// ============================================================================

import { achievementLevel, courseLabel, courseTitle, el, escapeHtml, fmtPercent, openSheet, skeletonCards, trendChartEl } from "./courses.js";
import { GLYPHS, arcGauge, glassButton, pageHeader, pager, pct } from "./ui-kit.js";
import { fmtDay, fullCode, letterBadge, scheduleOf, shadeColors, subjectBadge, subjectStyle } from "./subjects.js";
import { courseMeta, roomLabel } from "./course-names.js";
import { teacherFor, editTeacher } from "./teachers.js";
import { preferences } from "./personalization.js";
import { displayMark, markKind, markSource } from "./ta-client.js";
import { realMark, categorySummary } from "./history.js";
import { evaluationPhotos } from "./evaluation-photos.js";
import { animateGauge, countUp, marksHidden, motionEnabled, mountThumb, previousValue, rememberValue, replay } from "./motion.js";


/** Map a category label to its strand key: k / t / c / a / f (or ""). */
export function strandKey(category) {
  const s = String(category || "").toLowerCase();
  if (/knowledge|understanding/.test(s)) return "k";
  if (/think/.test(s)) return "t";
  if (/communicat/.test(s)) return "c";
  if (/applicat/.test(s)) return "a";
  if (/final|culminat|exam|other/.test(s)) return "f";
  return "";
}

function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso + "T00:00:00");
  if (isNaN(d)) return "";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

// Strand letters and their theme shade: K/U, T, C, A take shades 1–4 of the
// theme; Final/Culminating (and anything else) takes the accent.
const STRAND_STYLE = {
  k: ["K/U", 1],
  t: ["T", 2],
  c: ["C", 3],
  a: ["A", 4],
  f: ["F", 0],
};
/** The strand's shade: 1–4, or 0 for the accent. Expectations like "C2" or
 *  "B3" use their number, so C1, C2 and C3 look different. */
function strandShade(category) {
  const key = strandKey(category);
  if (key) return STRAND_STYLE[key][1];
  const n = /^[a-z]\s?(\d+)$/i.exec(String(category || "").trim())?.[1];
  return n ? ((Number(n) - 1) % 4) + 1 : 0;
}
function strandBadge(category) {
  const key = strandKey(category);
  const text = key ? STRAND_STYLE[key][0] : String(category || "?").trim().charAt(0).toUpperCase() || "?";
  return letterBadge(escapeHtml(text), strandShade(category));
}
/** The strand's colour, used to tint its mark pill. */
const strandTint = (category) => shadeColors(strandShade(category)).tint;

/** "24 / 24" when TeachAssist gave raw marks, else "". */
// "18 / 20" — left out entirely while Hide grades is on.
// "9 / 10" for a score, "Level 4+" for a task marked with a level.
const rawMark = (x) =>
  marksHidden() ? ""
    : typeof x?.mark === "number" && typeof x?.outOf === "number" ? `${x.mark} / ${x.outOf}`
      : typeof x?.level === "string" && x.level ? `Level ${x.level}`
        : "";

/** Weighted mean of evaluations (weight 1 when missing; weight 0 = formative, not counted). */
function weightedMean(list) {
  let sum = 0, w = 0;
  for (const e of list) {
    if (!Number.isFinite(e?.percent)) continue;
    const wt = Number.isFinite(e.weight) && e.weight >= 0 ? e.weight : 1;
    sum += e.percent * wt;
    w += wt;
  }
  return w ? sum / w : null;
}

/** Compare the same weighted task list with and without this assessment. */
export function evaluationImpact(e, evals) {
  if (categorySummary(evals)) return null;
  const without = weightedMean(evals.filter((item) => item !== e));
  const withTask = weightedMean(evals);
  return without == null || withTask == null ? null : withTask - without;
}

/** Open the detail screen for a (live or demo) course object. */
export async function openCourseDetail(container, course, signal) {
  let activeSeg = "evals";
  container.innerHTML = "";

  const rows = (Array.isArray(course.evaluations) ? course.evaluations : []).filter(
    (e) => Number.isFinite(e?.percent)
  );
  const summary = categorySummary(rows);
  const evals = summary ? rows.map((row) => ({
    ...row, summary: true, weight: row.courseWeight ?? row.weight, percent: realMark(row.percent),
  })) : rows;
  const mark = displayMark(course);
  const kind = markKind(course);
  const markLabel = markSource(course, kind) || "No mark yet";
  const { period, room, term } = scheduleOf(course);

  // ── Header: back · code ──
  const nav = el(
    pageHeader({
      title: fullCode(course) || courseLabel(course),
      subtitle: escapeHtml(courseTitle(course)),
      left: glassButton("back", "Back to courses", "data-back"),
    }),
  );
  nav.querySelector("[data-back]").addEventListener("click", () => window.AppNav.toCourses());
  container.appendChild(nav);

  // ── Pager: mark gauge · progression · course info ──
  const track = el(`<div class="g-pager" id="d-carousel"></div>`);
  const gaugePage = el(`
    <section class="g-page g-hero" aria-label="${markLabel} ${mark == null ? "not available" : fmtPercent(mark)}">
      <div class="g-gauge-wrap">
        <span class="g-hero-badge" aria-hidden="true">${subjectBadge(course.code)}</span>
        ${arcGauge(mark, { id: "course" })}
        <div class="g-gauge-center">
          <div class="g-hero-num private-mark">${pct(mark)}</div>
          ${realMark(course.midterm) != null && kind !== "midterm" ? `<div class="g-delta">Midterm ${pct(course.midterm)}</div>` : ""}
        </div>
      </div>
      <p class="g-caption">${markLabel}</p>
      ${mark != null && !marksHidden() ? `<p class="g-level private-mark">${achievementLevel(mark)}</p>` : ""}
    </section>`);
  track.appendChild(gaugePage);

  const labels = ["Mark"];
  if (evals.length && !summary) {
    // A running task average. Category summaries have no time axis.
    const rows = evals.map((e, i) => {
      const sofar = evals.slice(0, i + 1);
      const value = weightedMean(sofar) ?? sofar.reduce((a, x) => a + x.percent, 0) / sofar.length;
      return { date: i, value, label: e.name || e.category || "Assessment", detail: rawMark(e) ? `${rawMark(e)} (${fmtPercent(e.percent)})` : fmtPercent(e.percent) };
    });
    const page = el(`<section class="g-page g-hero" aria-label="Grade progression"></section>`);
    if (preferences().hideMarks) page.insertAdjacentHTML("beforeend", `<p class="g-empty-note">Hidden while “Hide grades” is on.</p>`);
    else page.append(trendChartEl(rows));
    page.append(el(`<p class="g-caption">Grade Progression</p>`));
    track.appendChild(page);
    labels.push("Grade progression");
  }

  const chip = (glyph, text) => `<span class="g-chip">${GLYPHS[glyph]}${text}</span>`;
  const chips = [
    period && chip("clock", `Period ${escapeHtml(String(period).replace(/^(period|p)\s*/i, ""))}`),
    room && chip("pin", escapeHtml(roomLabel(room))),
    term && chip("calendar", `${escapeHtml(fmtDay(term.start))} <span class="g-chip-arrow">${GLYPHS.arrowRight}</span> ${escapeHtml(fmtDay(term.end))}`),
    !term && courseMeta(courseLabel(course)) && chip("calendar", escapeHtml(courseMeta(courseLabel(course)))),
  ].filter(Boolean);
  const stat = (glyph, value, label) =>
    `<div class="g-stat">${GLYPHS[glyph]}<div><b class="private-mark">${value == null ? `<span class="g-pct g-none">No Mark</span>` : pct(Number(value))}</b><small>${label}</small></div></div>`;
  track.appendChild(
    el(`
    <section class="g-page g-info" aria-label="Course info">
      <div class="g-info-top">
        ${subjectBadge(course.code, "g-badge-xl")}
        <div class="g-chips">${chips.join("") || chip("clock", "Timetable details not listed")}</div>
      </div>
      <div class="g-stats">
        ${stat("percent", realMark(course.midterm), "Midterm")}
        ${stat("seal", course.final ?? course.finalMark ?? null, "Final")}
      </div>
    </section>`),
  );
  labels.push("Course info");
  container.appendChild(track);
  container.appendChild(pager(track, labels));
  if (mark != null) {
    const key = `course:${course.code || courseLabel(course)}`;
    const from = previousValue(key, 0);
    animateGauge(gaugePage, mark, { from });
    countUp(gaugePage.querySelector(".g-hero-num .g-pct"), mark, {
      from,
      duration: 1100,
      format: (v) => `${(Math.round(v * 10) / 10).toFixed(1)}<small>%</small>`,
      html: true,
    });
    rememberValue(key, mark);
  }

  // ── Segmented: Evaluations / Breakdown ──
  const seg = el(`
    <div class="segmented g-segmented" role="tablist" aria-label="Course details">
      <button type="button" role="tab" data-seg="evals"><svg class="seg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M5 20v-6M10 20V9M15 20v-9M20 20V5"/></svg>Evaluations</button>
      <button type="button" role="tab" data-seg="breakdown"><svg class="seg-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9h-9Z"/><path d="M15 3.5A9 9 0 0 1 20.5 9H15Z"/></svg>Breakdown</button>
    </div>
  `);
  const content = el(`<div id="seg-content" class="g-list" role="tabpanel" tabindex="0"></div>`);
  container.appendChild(seg);
  container.appendChild(content);

  const tabs = [...seg.querySelectorAll("button")];
  for (const tab of tabs) {
    tab.id = "course-tab-" + tab.dataset.seg;
    tab.setAttribute("aria-controls", content.id);
  }
  const moveSegThumb = mountThumb(seg, { inset: 5, radius: "999px" });
  const show = (s) => {
    activeSeg = s;
    content.setAttribute("aria-labelledby", "course-tab-" + s);
    tabs.forEach((b) => {
      b.tabIndex = b.dataset.seg === s ? 0 : -1;
      b.classList.toggle("active", b.dataset.seg === s);
      b.setAttribute("aria-selected", String(b.dataset.seg === s));
    });
    moveSegThumb(seg.querySelector("button.active"));
    const changed = content.childElementCount > 0 && content.dataset.seg !== s;
    content.dataset.seg = s;
    content.innerHTML = "";
    content.appendChild(s === "evals" ? buildEvals(evals, kind, course) : buildBreakdown(evals, course));
    // The new view slides in from the side it was pulled from.
    if (changed && motionEnabled()) {
      content.style.setProperty("--seg-dir", s === "evals" ? "-1" : "1");
      replay(content, "g-seg-enter");
    }
  };
  // Dragging the glass thumb pulls the list with it, so the switch to the
  // other view is felt before it's committed (js/glass.js initSegmentLens).
  seg.addEventListener("g-seg-drag", (e) => {
    const d = e.detail.progress - (activeSeg === "evals" ? 0 : 1);
    content.classList.add("g-seg-following");
    content.style.transform = `translateX(${(-d * 36).toFixed(1)}px)`;
    content.style.opacity = String(1 - Math.min(0.55, Math.abs(d) * 0.55));
  });
  seg.addEventListener("g-seg-drag-end", () => {
    content.classList.remove("g-seg-following");
    content.style.transform = "";
    content.style.opacity = "";
  });
  window.addEventListener("resize", () => moveSegThumb(seg.querySelector("button.active")), { signal });
  tabs.forEach((b) => b.addEventListener("click", () => show(b.dataset.seg)));
  seg.addEventListener("keydown", (event) => {
    const index = tabs.indexOf(event.target);
    if (index < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
    const next = { ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length,
      Home: 0, End: tabs.length - 1 }[event.key];
    if (!Number.isInteger(next)) return;
    event.preventDefault();
    tabs[next].focus();
    show(tabs[next].dataset.seg);
  });
  show(activeSeg);
  requestAnimationFrame(() => moveSegThumb(seg.querySelector("button.active")));

  container.appendChild(teacherCard(course));
}

/** Teacher contact card — add once, then tap to email. */
function teacherCard(course) {
  const t = teacherFor(course);
  const card = el(`
    <section class="card teacher-card">
      <div class="person-row">
        <span class="avatar">${t.name ? escapeHtml(t.name.replace(/^(mr|ms|mrs|dr|mx)\.?\s+/i, "").charAt(0).toUpperCase()) : "?"}</span>
        <div class="person-main">
          <div class="eyebrow">TEACHER</div>
          <b>${t.name ? escapeHtml(t.name) : "Add your teacher"}</b>
          <p class="small muted">${t.name ? escapeHtml([roomLabel(t.room), t.help && `Extra help: ${t.help}`].filter(Boolean).join(" · ") || "Add room and extra-help times") : "Name, email, room and extra-help times"}</p>
        </div>
        ${t.email ? `<a class="btn secondary" href="mailto:${encodeURIComponent(t.email)}?subject=${encodeURIComponent(courseLabel(course))}">Email</a>` : ""}
        <button type="button" class="btn ghost" data-edit>${t.name ? "Edit" : "Add"}</button>
      </div>
    </section>`);
  card.querySelector("[data-edit]").onclick = () => editTeacher(course, () => card.replaceWith(teacherCard(course)));
  return card;
}

// ── Evaluations list (letter badge + name + weight + mark → detail sheet) ──
function buildEvals(evals, kind, course) {
  const frag = document.createElement("div");
  frag.className = "g-list";
  if (course?.evaluationsPending) {
    frag.appendChild(el(`<p class="g-empty-note" role="status">Loading your latest assignments from TeachAssist…</p>`));
    if (!evals.length) {
      frag.appendChild(el(`<div class="g-list" aria-hidden="true">${skeletonCards(3)}</div>`));
      return frag;
    }
  } else if (!evals.length && course?.reportError) {
    frag.appendChild(el(`<div class="card empty-inline" role="status"><b>Couldn't load your assignments</b>TeachAssist was too slow to send this course's report just now. Refresh in a minute to try again.</div>`));
    return frag;
  }
  if (course?.evaluationsSaved && !course.evaluationsPending) {
    frag.appendChild(el(`<p class="g-empty-note">This report is from your last saved copy.</p>`));
  }
  if (!evals.length) {
    frag.appendChild(
      el(`<div class="card empty-inline" role="status"><b>No evaluations yet</b>${
        kind === "midterm"
          ? "Showing the midterm mark — individual assessments aren't posted yet."
          : course?.saved && kind
            ? "Showing the last saved mark for this course."
          : kind === "current"
            ? "TeachAssist shows a mark for this course but no individual assessments yet."
            : 'Nothing has been posted for this course yet, or it shows "please see teacher" on TeachAssist.'
      }</div>`)
    );
    return frag;
  }
  // What "Weight" means, once, above the list.
  if (categorySummary(evals)) {
    frag.appendChild(el(`<p class="g-weight-note">TeachAssist provided category totals only. An unposted 0% category is excluded from estimates.</p>`));
  } else if (evals.some((e) => e.weight != null)) {
    frag.appendChild(el(`<p class="g-weight-note">Weights come from TeachAssist and compare tasks with each other: a weight of 10 counts twice as much as a weight of 5. They aren't percentages of your final mark.</p>`));
  }
  evals.forEach((e, i) => {
    const sub = [rawMark(e) ? `<span class="g-mono private-mark">${escapeHtml(rawMark(e))}</span>` : "", e.weight != null ? `Weight: <span class="g-mono">${escapeHtml(String(e.weight))}</span>` : "", fmtDate(e.date)].filter(Boolean).join(" · ");
    const row = el(`
      <button type="button" class="g-row eval-row" style="--tint:${strandTint(e.category || e.name)}" aria-haspopup="dialog">
        ${strandBadge(e.category || e.name)}
        <span class="g-row-main">
          <b>${escapeHtml(e.name || e.category || "Assessment")}</b>
          ${sub ? `<small>${sub}</small>` : ""}
        </span>
        <span class="g-row-value">${pct(e.percent)}</span>
        <span class="g-chev">${GLYPHS.chevron}</span>
      </button>
    `);
    row.style.setProperty("--m-i", String(i));
    row.addEventListener("click", () => openEvaluation(e, evals, course));
    frag.appendChild(row);
  });
  return frag;
}

/** The strand's short label for its round badge: "K/U", "T"… or "C2". */
function strandLetter(category) {
  const key = strandKey(category);
  if (key) return STRAND_STYLE[key][0];
  const label = String(category || "").trim();
  return label.length <= 3 ? label.toUpperCase() || "?" : label.charAt(0).toUpperCase();
}

/**
 * One strand as a glass tile: round badge · name and weight / glowing bar ·
 * `right` (raw mark or entry count) / percent. Shared by the evaluation sheet
 * and the Breakdown tab; the bar stays empty while Hide grades is on.
 */
function strandTile(category, weight, right, percent, i = 0, rightIsMark = true) {
  const name = String(category || "Mark");
  const letter = strandLetter(name);
  const width = marksHidden() || typeof percent !== "number" ? 0 : Math.max(0, Math.min(100, percent));
  const c = shadeColors(strandShade(name));
  return `<div class="ev-strand" aria-label="${escapeHtml(name)}" style="--m-i:${i};--tint:${c.tint};--b-from:${c.from};--b-to:${c.to}">
    <span class="ev-letter${letter.length > 2 ? " ev-letter-sm" : ""}" aria-hidden="true">${escapeHtml(letter)}</span>
    <span class="ev-strand-label">${letter.toUpperCase() !== name.toUpperCase() ? `<b>${escapeHtml(name).replace(/\//g, "/<wbr>")}</b>` : ""}${weight != null ? `<span>Weight: ${escapeHtml(String(weight))}</span>` : ""}</span>
    <span class="ev-raw g-mono${rightIsMark ? " private-mark" : ""}">${right}</span>
    <span class="ev-bar" aria-hidden="true"><i style="width:${width}%"></i></span>
    <span class="ev-value private-mark">${pct(percent)}</span>
  </div>`;
}

/** Bottom sheet for one evaluation: big mark, strand bars, impact. */
function openEvaluation(e, evals, course) {
  const impact = evaluationImpact(e, evals);
  const strands = Array.isArray(e.strands) && e.strands.length ? e.strands : [{ category: e.category || e.name, percent: e.percent, weight: e.weight, mark: e.mark, outOf: e.outOf, level: e.level }];
  const s = subjectStyle(course?.code);
  const caption = [e.summary ? "Category summary" : "Overall", rawMark(e), fmtDate(e.date)].filter(Boolean).map(escapeHtml).join(" · ");
  const body = el(`
    <div class="ev" style="--tint:${s.tint};--b-from:${s.from};--b-to:${s.to}">
      <div class="ev-head">
        <span class="ev-icon" aria-hidden="true">${s.icon}</span>
        <h2 id="ev-title">${escapeHtml(e.name || e.category || "Assessment")}</h2>
        <div class="ev-mark private-mark">${pct(e.percent)}</div>
        <p class="ev-caption">${caption}</p>
      </div>
      <div class="ev-strands">
        ${strands.map((x) => strandTile(x.category, x.weight, escapeHtml(rawMark(x)), x.percent)).join("")}
      </div>
      ${e.feedback ? `<p class="ev-feedback">“${escapeHtml(e.feedback)}”</p>` : ""}
      ${
        impact != null && Math.abs(impact) >= 0.05 && !preferences().hideMarks
          ? `<div class="ev-impact ${impact >= 0 ? "up" : "down"}">
              <span class="ev-impact-icon" aria-hidden="true">${impact >= 0 ? GLYPHS.trendUp : GLYPHS.trendDown}</span>
              <p>This evaluation ${impact >= 0 ? "raised" : "lowered"} your weighted assignment average by about <b>${Math.abs(Math.round(impact * 10) / 10).toFixed(1)} percentage points</b></p>
            </div>`
          : ""
      }
    </div>`);
  // Teachers enter their own titles and TeachAssist doesn't classify the task.
  const photos = evaluationPhotos(course, e, evals);
  if (photos) body.querySelector(".ev-head").after(photos.root);
  const { close } = openSheet(" ", body, {
    className: "sheet-eval",
    labelledBy: "ev-title",
    onClose() {
      window.removeEventListener("hashchange", close);
      window.removeEventListener("pagehide", close);
      photos?.dispose();
    },
  });
  window.addEventListener("hashchange", close);
  window.addEventListener("pagehide", close);
  void photos?.load();
}

/**
 * Weighted average per category, in TeachAssist strand order. Uses each
 * evaluation's strands when present (K/T/C/A marks, or expectations like "C2"
 * for Overall Expectation courses); labels that aren't K/T/C/A/F get their own
 * row after the standard strands.
 */
export function strandBreakdown(evals) {
  const order = ["k", "t", "c", "a", "f"];
  const names = {
    k: "Knowledge/Understanding",
    t: "Thinking",
    c: "Communication",
    a: "Application",
    f: "Final/Culminating",
  };
  const acc = new Map();
  for (const e of evals) {
    const parts = Array.isArray(e.strands) && e.strands.length ? e.strands : [e];
    for (const p of parts) {
      if (!Number.isFinite(p?.percent)) continue;
      const label = String(p.category || "").trim();
      const known = strandKey(label) || (label ? "" : "f");
      const key = known || `x:${label}`;
      const w = Number.isFinite(p.weight) && p.weight >= 0 ? p.weight : 1;
      if (!acc.has(key)) acc.set(key, { key, name: known ? names[known] : label, sum: 0, weight: 0, plain: 0, count: 0 });
      const a = acc.get(key);
      a.sum += p.percent * w;
      a.weight += w;
      a.plain += p.percent;
      a.count += 1;
    }
  }
  const rank = (k) => (order.includes(k) ? order.indexOf(k) : order.length);
  return [...acc.values()]
    .sort((x, y) => rank(x.key) - rank(y.key) || x.name.localeCompare(y.name, undefined, { numeric: true }))
    .map((a) => ({
      key: a.key,
      name: a.name,
      // Weight-0 (formative) entries only count when nothing else is weighted.
      average: a.weight > 0 ? a.sum / a.weight : a.plain / a.count,
      weight: a.weight,
      count: a.count,
    }));
}

// ── Breakdown (weighted per-category segmented bars) ──
function buildBreakdown(evals, course) {
  const frag = document.createElement("div");
  frag.className = "g-list";
  if (!evals.length) {
    frag.appendChild(el(`<div class="card empty-inline" role="status"><b>No breakdown yet</b>The category breakdown appears once TeachAssist lists individual assessments for this course.</div>`));
    return frag;
  }
  const s = subjectStyle(course?.code);
  const summary = categorySummary(evals);
  const tiles = summary ? evals.map((e, i) =>
    strandTile(e.name, e.weight, "Category", e.percent, i, false),
  ) : strandBreakdown(evals).map((x, i) =>
    strandTile(x.name, Math.round(x.weight * 10) / 10, `${x.count} ${x.count === 1 ? "entry" : "entries"}`, x.average, i, false),
  );
  if (summary) {
    frag.appendChild(el(`<p class="g-weight-note">These are category totals from TeachAssist. We use each category’s share of the course when available. A 0% here is treated as unposted.</p>`));
  } else frag.appendChild(el(`<p class="g-weight-note">Each category's mark is the weighted average of its marked tasks, and its weight is the total weight of those tasks. Tasks without a mark yet don't count.</p>`));
  frag.appendChild(el(`<div class="ev ev-breakdown" style="--tint:${s.tint};--b-from:${s.from};--b-to:${s.to}"><div class="ev-strands">${tiles.join("")}</div></div>`));
  return frag;
}
