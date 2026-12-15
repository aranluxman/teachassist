// ============================================================================
// Export Grades — a spreadsheet (CSV) of the student's marks
// ----------------------------------------------------------------------------
//   simple   — one row per course: code, name, teacher, displayed mark, midterm, source
//   detailed — one row per assessment strand: what it was, its strand mark,
//              score, weight, date and feedback
// The file is made on the device; nothing is uploaded.
// ============================================================================

import { courseTitle, courseLabel } from "./courses.js";
import { displayMark, markSource } from "./ta-client.js";
import { teacherFor } from "./teachers.js";
import { realMark, categorySummary } from "./history.js";

const round = (v) => (typeof v === "number" && isFinite(v) ? Math.round(v * 10) / 10 : "");

/** One CSV cell. Text that a spreadsheet would run as a formula is defused. */
export function csvCell(value) {
  if (value == null) return "";
  if (typeof value === "number") return isFinite(value) ? String(value) : "";
  let text = String(value);
  if (/^(?:[\t\r\n]|\s*[=+\-@])/u.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const csv = (rows) => rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";

function usable(courses) {
  return (Array.isArray(courses) ? courses : []).filter(Boolean);
}

/** The export as CSV text. `kind` is "simple" or "detailed". */
export function gradesCsv(courses, kind = "simple") {
  const list = usable(courses);
  if (kind === "detailed") {
    const rows = [["Course code", "Course", "Assessment", "Strand", "Mark (%)", "Score", "Out of", "Weight", "Date", "Feedback"]];
    for (const c of list) {
      const code = courseLabel(c), name = courseTitle(c);
      const evals = Array.isArray(c.evaluations) ? c.evaluations : [];
      const summary = categorySummary(evals);
      for (const e of evals) {
        if (summary) {
          rows.push([code, name, "Category summary", e.name || e.category, round(realMark(e.percent)),
            "", "", round(e.courseWeight ?? e.weight), "", ""]);
          continue;
        }
        const parts = Array.isArray(e?.strands) && e.strands.length ? e.strands : [e];
        for (const p of parts) {
          rows.push([code, name, e?.name || "", p?.category || "", round(p?.percent),
            round(p?.mark), round(p?.outOf), round(p?.weight ?? e?.weight), e?.date || "", e?.feedback || ""]);
        }
      }
    }
    return csv(rows);
  }
  const rows = [["Course code", "Course", "Teacher", "Displayed mark (%)", "Midterm (%)", "Mark source"]];
  for (const c of list) {
    rows.push([courseLabel(c), courseTitle(c), teacherFor(c).name, round(displayMark(c)), round(realMark(c.midterm)), markSource(c)]);
  }
  return csv(rows);
}

export function exportFileName(kind, date = new Date()) {
  const day = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
  return `teachassist-grades-${kind === "detailed" ? "detailed" : "simple"}-${day}.csv`;
}

/**
 * Hand the file to the student: the share sheet on phones (Save to Files,
 * Drive, AirDrop…), a normal download elsewhere. Resolves to "shared",
 * "downloaded" or "cancelled".
 */
export async function deliverGrades(courses, kind, active = () => true) {
  const name = exportFileName(kind);
  // The byte-order mark makes Excel read accents (e.g. Français) correctly.
  const blob = new Blob(["﻿", gradesCsv(courses, kind)], { type: "text/csv;charset=utf-8" });
  const touch = globalThis.matchMedia?.("(pointer: coarse)")?.matches;
  if (touch && typeof File === "function" && navigator.canShare && navigator.share) {
    const file = new File([blob], name, { type: "text/csv" });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: "TeachAssist grades" });
        return "shared";
      } catch (error) {
        if (error?.name === "AbortError") return "cancelled";
        // Share failed for another reason: fall back to a download.
      }
    }
  }
  if (!active()) return "cancelled";
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return "downloaded";
}
