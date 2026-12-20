import { settingsPanel } from "./settings-panel.js";
import { installCard } from "./install.js";
import { notificationSettings } from "./notification-settings.js";
import {
  preferences,
  savePreferences,
} from "./personalization.js";
// ============================================================================
// Settings
// ----------------------------------------------------------------------------
// The main page is the App Settings panel + Help & Legal (settings-panel.js).
// Each row opens its own page (#settings/<view>) with a back button:
//   theme (Appearance) · accessibility · notifications · privacy · install
//   · account · help
// ============================================================================

import { el, escapeHtml, openSheet } from "./courses.js";
import {
  studentNumber,
  signOut,
  getCourses,
  getSavedCourses,
  loginScope,
  isDemo,
} from "./ta-client.js";
import { deviceVerificationAvailable, deviceVerificationError } from "./device-sign-in.js";
import { appLockMode, enableAppLock, disableAppLock, lockApp } from "./app-lock.js";
import { deliverGrades } from "./grade-export.js";
import { isSharedDevice } from "./device-store.js";
import { mountThumb, stagger } from "./motion.js";
import { TEXT_SIZES, FONTS, preloadFonts } from "./customize.js";
import { APPEARANCES, COLORS, orbFill, setTheme, themeChoice, themeLabel } from "./theme.js";
import { glassButton, pageHeader, GLYPHS, iconTile } from "./ui-kit.js";
import { CONTACT_FORM_URL, CONTACT_EMAIL } from "./config.js";
import { deleteCloudData } from "./cloud-store.js";
import { forgetStudentData } from "./student-store.js";
import { deleteEvaluationPhotos } from "./evaluation-photo-store.js";

// Each settings group's heading icon, keyed by its title.
const GROUP_ICONS = {
  You: "person",
  Appearance: "palette",
  Accessibility: "access",
  "Courses & privacy": "shield",
  Notifications: "bell",
  "Account & data": "person",
  "Help & feedback": "compose",
  Legal: "doc",
};
/** Put the matching icon in front of every group heading (look only). */
function decorateGroups(root) {
  for (const h of root.querySelectorAll(".card > h2")) {
    const glyph = GROUP_ICONS[h.textContent.trim()];
    if (glyph && !h.querySelector(".ui-h-icon")) h.insertAdjacentHTML("afterbegin", `<span class="ui-h-icon" aria-hidden="true">${GLYPHS[glyph]}</span>`);
  }
}

const APP_VERSION = "5.0.0";

/** The Theme page: a live preview, the appearance switch and the colour tiles. */
export function renderThemeSettings(container) {
  container.innerHTML = "";
  const head = el(pageHeader({ title: "Appearance", left: glassButton("back", "Back to settings", "data-back") }));
  head.querySelector("[data-back]").onclick = () => window.AppNav.toSettings();
  container.append(head);

  const { appearance } = themeChoice();
  const name = preferences().name;
  // The sample card is drawn only from theme tokens, so it repaints live as
  // a colour or appearance is tapped. Its mark is made up, never a real one.
  const body = el(`
    <div class="theme-page">
      <section class="card theme-hero">
        ${iconTile("palette")}
        <div><b>${COLORS.length} themes</b><p>Choose a theme that fits your style.</p></div>
        <button type="button" class="theme-preview-btn" aria-expanded="false" aria-controls="theme-preview">${GLYPHS.eye}Preview</button>
      </section>
      <div class="card theme-preview" id="theme-preview" hidden>
        <div class="tp-top">
          <div><b>Hi ${escapeHtml(name || "there")}</b><small>Overall average</small><span class="tp-mark">91.4<small>%</small></span></div>
          <svg class="tp-ring" viewBox="0 0 44 44" aria-hidden="true"><circle cx="22" cy="22" r="18"/><circle cx="22" cy="22" r="18" pathLength="100" stroke-dasharray="91.4 100"/></svg>
        </div>
        <div class="tp-row"><span class="tp-btn">Refresh</span><span class="tp-chip">Sample</span></div>
      </div>
      <h2 class="g-section">Mode</h2>
      <div class="segmented g-segmented" role="radiogroup" aria-label="Light or dark mode">
        ${APPEARANCES.map((a) => `<button type="button" role="radio" data-appearance="${a.id}" aria-checked="${a.id === appearance}" class="${a.id === appearance ? "active" : ""}">${a.name}</button>`).join("")}
      </div>
      <h2 class="g-section">Color</h2>
      <p class="theme-hint">Tap a colour again for its next shade, or tap a dot.</p>
      <div class="theme-grid" role="radiogroup" aria-label="Color">
        ${COLORS.map(
          (c) => `<div class="theme-tile" data-color="${c.id}" style="--tile-tint:${c.tint}">
          <button type="button" role="radio" class="theme-pick" aria-checked="false"><span class="theme-orb"></span></button>
          <b class="theme-name" aria-hidden="true">${c.name}</b>
          <span class="theme-dots">${c.dots.map((d, i) => `<button type="button" class="theme-dot" data-shade="${i}" aria-pressed="false" aria-label="${c.name}, shade ${i + 1} of ${c.dots.length}" style="--dot:${d}"></button>`).join("")}</span>
          <span class="theme-check" aria-hidden="true">${GLYPHS.check}</span>
        </div>`,
        ).join("")}
      </div>
    </div>`);
  container.append(body);

  const previewBtn = body.querySelector(".theme-preview-btn");
  const preview = body.querySelector(".theme-preview");
  previewBtn.addEventListener("click", () => {
    preview.hidden = !preview.hidden;
    previewBtn.setAttribute("aria-expanded", String(!preview.hidden));
  });

  const seg = body.querySelector(".segmented");
  const moveThumb = mountThumb(seg, { inset: 5, radius: "999px" });
  requestAnimationFrame(() => moveThumb(seg.querySelector(".active")));
  seg.querySelectorAll("button").forEach((b) =>
    b.addEventListener("click", () => {
      setTheme({ appearance: b.dataset.appearance });
      seg.querySelectorAll("button").forEach((x) => {
        x.classList.toggle("active", x === b);
        x.setAttribute("aria-checked", String(x === b));
      });
      moveThumb(b);
    }),
  );
  // Tapping a colour picks its first shade; tapping it again steps through
  // the four, back to the first. A dot jumps straight to its shade.
  const tiles = body.querySelectorAll(".theme-tile");
  const showChoice = () => {
    const now = themeChoice();
    tiles.forEach((tile) => {
      const c = COLORS.find((x) => x.id === tile.dataset.color);
      const on = c.id === now.color;
      const shade = on ? now.shade : 0;
      tile.classList.toggle("is-on", on);
      const pick = tile.querySelector(".theme-pick");
      pick.setAttribute("aria-checked", String(on));
      pick.setAttribute("aria-label", on ? `${c.name}, shade ${shade + 1} of ${c.dots.length}. Tap for the next shade.` : c.name);
      tile.querySelector(".theme-orb").style.background = orbFill(c.dots[shade]);
      tile.querySelectorAll(".theme-dot").forEach((dot) => dot.setAttribute("aria-pressed", String(on && Number(dot.dataset.shade) === shade)));
    });
  };
  tiles.forEach((tile) => {
    const id = tile.dataset.color;
    const count = COLORS.find((c) => c.id === id).dots.length;
    tile.querySelector(".theme-pick").addEventListener("click", () => {
      const now = themeChoice();
      setTheme(now.color === id ? { shade: (now.shade + 1) % count } : { color: id, shade: 0 });
      showChoice();
    });
    tile.querySelectorAll(".theme-dot").forEach((dot) =>
      dot.addEventListener("click", () => {
        setTheme({ color: id, shade: Number(dot.dataset.shade) });
        showChoice();
      }),
    );
  });
  showChoice();

  // Glass on/off lives with the look of the app.
  const glass = switchGroup("", "", [["glass", "Translucent surfaces", "Frosted navigation and layered depth"]]);
  body.append(el(`<h2 class="g-section">Style</h2>`), glass);
  stagger(container.children);
}

/** A card of on/off preference rows. `title` "" leaves the heading out. */
function switchGroup(title, note, rows) {
  const prefs = preferences();
  const row = ([id, name, desc]) =>
    `<label class="preference-row"><span><b>${name}</b><small>${desc}</small></span><input type="checkbox" role="switch" data-pref="${id}" ${prefs[id] ? "checked" : ""}></label>`;
  const node = el(`<section class="card settings-group preference-list">${title ? `<h2>${title}</h2>` : ""}${note ? `<p class="group-note">${note}</p>` : ""}${rows.map(row).join("")}</section>`);
  node.querySelectorAll("input[data-pref]").forEach((input) =>
    input.addEventListener("change", () => savePreferences({ [input.dataset.pref]: input.checked })),
  );
  return node;
}

/**
 * A card of choices, one picked at a time (text size, font). `options` are
 * [id, label, description, inline style for the option's own preview].
 */
function choiceGroup(title, note, key, options, className = "") {
  const current = preferences()[key];
  const node = el(`<section class="card settings-group choice-group ${className}"><h2>${escapeHtml(title)}</h2>${note ? `<p class="group-note">${escapeHtml(note)}</p>` : ""}<div class="choice-grid" role="radiogroup" aria-label="${escapeHtml(title)}"></div></section>`);
  const grid = node.querySelector(".choice-grid");
  for (const [id, label, desc, style] of options) {
    const b = el(`<button type="button" class="choice" role="radio" aria-checked="${id === current}" data-choice="${id}"${style ? ` style="${style}"` : ""}><b>${escapeHtml(label)}</b>${desc ? `<small>${escapeHtml(desc)}</small>` : ""}</button>`);
    b.onclick = () => {
      savePreferences({ [key]: id });
      grid.querySelectorAll(".choice").forEach((c) => c.setAttribute("aria-checked", String(c === b)));
    };
    grid.append(b);
  }
  return node;
}

// Each font option is drawn in its own lettering (single quotes: these go
// inside a style="" attribute).
const FONT_PREVIEW = {
  default: "-apple-system, BlinkMacSystemFont, 'Inter', system-ui, sans-serif",
  rounded: "'Nunito', ui-rounded, sans-serif",
  readable: "'Atkinson Hyperlegible', sans-serif",
  serif: "'Lora', Georgia, serif",
};

/** Live sample of what the chosen text size and font look like. */
function lookPreview() {
  return el(`<section class="card settings-group look-preview" aria-label="Preview">
    <p class="look-preview-label">Preview</p>
    <div class="look-preview-row"><span><b>Math, Grade 9</b><small>MTH1W · Ms. Patel</small></span><span class="g-pct">92.5<small>%</small></span></div>
    <p class="look-preview-body">Your marks, schedule and guidance will look like this.</p>
  </section>`);
}

// Each Settings row's own page: its title and what goes on it.
const PAGES = {
  accessibility: ["Accessibility", () => [
    (preloadFonts(), lookPreview()),
    choiceGroup("Text size", "Makes the words and marks bigger or smaller everywhere in the app.", "textSize",
      TEXT_SIZES.map(([id, label, scale]) => [id, label, "", `font-size:${Math.round(15 * scale)}px`]), "choice-sizes"),
    choiceGroup("Font", "Pick the lettering you find easiest to read.", "font",
      FONTS.map(([id, label, desc]) => [id, label, desc, `font-family:${FONT_PREVIEW[id]}`])),
    switchGroup("Reading & motion", "Your device's reduce-motion setting is always respected too. With animations off, swipes still settle quickly so they feel right.", [
      ["boldText", "Bold text", "Makes regular text heavier and easier to read"],
      ["motion", "Interface animations", "Gentle transitions, count-ups and sparkles"],
    ]),
  ]],
  experience: ["Experience", () => [switchGroup("", "Make the app feel the way you like.", [
    ["haptics", "Haptic feedback", "A light vibration when you tap buttons and switches (Android, and iPhone with iOS 18 or later)"],
    ["refreshButton", "Refresh button", "Show a ↻ button at the top of your courses to check for new marks"],
    ["compactHome", "Compact home", "Smaller average circle and slimmer course cards, so more courses fit on one screen"],
  ])]],
  notifications: ["Notifications", () => [notificationSettings()]],
  privacy: ["Courses & Privacy", () => [switchGroup("", "", [
    ["hideMarks", "Hide grades", "Conceal marks everywhere: courses, GPA, Dreams and notifications. Also the eye button on your courses"],
    ["currentTermOnly", "Current semester only", "Hide courses from other semesters"],
  ]), privacyCard()]],
  install: ["Install the App", () => [installCard() || el(`<section class="card settings-group"><p class="group-note">TeachAssist is already installed on this device.</p></section>`)]],
  account: ["Account & Data", () => [accountCard()]],
  help: ["Help & Legal", () => [contactCard(), legalCard()]],
};
export const SETTINGS_PAGES = ["theme", ...Object.keys(PAGES)];

/** One Settings row's page: back button, title, its cards. */
export function renderSettingsPage(container, view) {
  if (view === "theme") return renderThemeSettings(container);
  const [title, build] = PAGES[view];
  container.innerHTML = "";
  const head = el(pageHeader({ title, left: glassButton("back", "Back to settings", "data-back") }));
  head.querySelector("[data-back]").onclick = () => window.AppNav.toSettings();
  container.append(head);
  for (const card of build()) {
    // The page title already names it, so drop a card heading that repeats it.
    const h = card.querySelector?.(":scope > h2, :scope .card > h2");
    if (h && h.textContent.trim().toLowerCase() === title.toLowerCase()) h.remove();
    container.append(card);
  }
  decorateGroups(container);
  stagger(container.children);
}

/** Render the Settings screen. */
export async function renderSettings(container) {
  container.innerHTML = "";
  container.appendChild(
    el(`<div class="screen-header v5-header"><div><h1>Settings</h1><p>Saved on this device, separately for each account.</p></div></div>`),
  );

  // App Settings + Help & Legal: each row opens its own page.
  container.append(settingsPanel());
  container.appendChild(
    el(
      `<div class="muted small" style="text-align:center;margin-top:18px">TeachAssist Dashboard · v${APP_VERSION}</div>`,
    ),
  );
  container.appendChild(el(MADE_BY));
  stagger(container.children);
}

const CHEVRON = `<span class="pref-chev" aria-hidden="true">${GLYPHS.chevron}</span>`;

/** Courses & Privacy: Export Grades and Lock App with Biometrics. */
function privacyCard() {
  const card = el(`<section class="card settings-group preference-list privacy-card">
    <button type="button" class="preference-row pref-link" data-export>
      <span><b>Export Grades</b><small>Prepare a simple or detailed export of your grades.</small></span>${CHEVRON}
    </button>
    <label class="preference-row">
      <span><b>Lock App with Biometrics</b><small>Require your fingerprint, face, or screen lock to unlock the app.</small></span>
      <input type="checkbox" role="switch" data-lock-toggle aria-describedby="lock-status">
    </label>
    <button type="button" class="preference-row pref-link hidden" data-lock-now>
      <span><b>Lock now</b><small>It also locks each time you open the app, and after 1 minute away.</small></span>${CHEVRON}
    </button>
    <p class="group-note lock-status" id="lock-status" role="status" aria-live="polite" data-lock-status></p>
  </section>`);
  card.querySelector("[data-export]").onclick = openExportSheet;

  const toggle = card.querySelector("[data-lock-toggle]");
  const lockNow = card.querySelector("[data-lock-now]");
  const status = card.querySelector("[data-lock-status]");
  const ON = {
    encrypted: "On. Your saved sign-in is encrypted on this device and only opens with your face, fingerprint or screen lock.",
    check: "On. TeachAssist asks for your face, fingerprint or screen lock each time it opens.",
  };
  const show = () => {
    const mode = appLockMode();
    toggle.checked = !!mode;
    lockNow.classList.toggle("hidden", !mode);
    status.textContent = ON[mode] || "";
  };
  show();
  if (isDemo() || isSharedDevice()) {
    toggle.disabled = true;
    status.textContent = isDemo() ? "Sign in with your TeachAssist account to lock the app." : "The app lock isn’t available on a shared computer.";
  } else {
    deviceVerificationAvailable().then((ok) => {
      if (ok || appLockMode()) return;
      toggle.disabled = true;
      status.textContent = "This browser can’t use your face, fingerprint or screen lock. Try Safari or Chrome on your phone.";
    });
  }
  toggle.addEventListener("change", async () => {
    toggle.disabled = true;
    try {
      if (toggle.checked) {
        status.textContent = "Waiting for your device…";
        await enableAppLock();
      } else {
        disableAppLock();
      }
      show();
      if (!toggle.checked) status.textContent = "Off. TeachAssist opens without asking.";
    } catch (error) {
      show();
      status.textContent = deviceVerificationError(error);
    } finally {
      toggle.disabled = false;
    }
  });
  lockNow.onclick = () => lockApp();
  return card;
}

/** Export Grades sheet: pick simple or detailed, then save or share the file. */
function openExportSheet() {
  const account = loginScope();
  const body = el(`<div class="export-sheet">
    <p class="group-note">The CSV file includes your grades even when Hide grades is on. It stays on this device unless you choose to share it.</p>
    <div class="export-options">
      <button type="button" class="export-option" data-kind="simple">
        ${iconTile("list")}
        <span><b>Simple</b><small>One row per course with the teacher, displayed mark, midterm and source of the mark.</small></span>
      </button>
      <button type="button" class="export-option" data-kind="detailed">
        ${iconTile("chart")}
        <span><b>Detailed</b><small>Every assessment, with each strand’s mark, score, weight, date and feedback.</small></span>
      </button>
    </div>
    <p class="group-note export-status" role="status" aria-live="polite" data-export-status></p>
  </div>`);
  const active = () => account === loginScope() && body.isConnected && !body.closest("[inert]");
  const status = body.querySelector("[data-export-status]");
  const buttons = [...body.querySelectorAll("[data-kind]")];
  for (const button of buttons) {
    button.onclick = async () => {
      buttons.forEach((b) => (b.disabled = true));
      status.textContent = "Preparing your grades…";
      try {
        const courses = await getCourses().catch(async () => active() ? (await getSavedCourses())?.courses : null);
        if (!active()) return;
        if (!Array.isArray(courses) || !courses.length) throw new Error("No grades to export yet. Open your courses first, then try again.");
        const result = await deliverGrades(courses, button.dataset.kind, active);
        status.textContent = result === "cancelled" ? "" : result === "shared" ? "Done ✓" : "Downloaded ✓ Check your Downloads folder.";
      } catch (error) {
        status.textContent = error?.message || "Couldn’t export your grades. Try again.";
      } finally {
        buttons.forEach((b) => (b.disabled = false));
      }
    };
  }
  openSheet("Export Grades", body, { className: "export-grades-sheet" });
}

/** Account & Data: who is signed in, refresh, Sign Out, Delete my data. */
function accountCard() {
  const account = el(`
    <section class="card settings-group"><h2>Account & data</h2>
    <div class="rows">
      <div class="row" style="cursor:default">
        ${iconTile("person")}
        <div class="row-main">
          <div class="row-title">${isDemo() ? "Demo mode" : "Signed in as"}</div>
          <div class="row-sub">${
            isDemo()
              ? "Browsing the bundled TeachAssist snapshot — sign out to use your real login."
              : `Student #${escapeHtml(studentNumber() || "—")}`
          }</div>
        </div>
      </div>
      <button class="row" id="refresh">
        ${iconTile("refresh")}
        <div class="row-main">
          <div class="row-title">Refresh from TeachAssist</div>
          <div class="row-sub" id="refresh-sub" role="status">${
            isDemo()
              ? "Demo data is bundled — nothing to re-scrape."
              : "Re-scrape your latest marks"
          }</div>
        </div>
        <span class="chevron"></span>
      </button>
    </div>
    <button class="btn danger" data-signout style="margin-top:14px">${GLYPHS.signout}Sign Out</button>
    ${isDemo() ? "" : `<button class="btn ghost delete-data" data-delete-data>Delete my data</button>
    <p class="small muted delete-data-note" role="status">Removes your cloud backup and this device's saved data, then signs you out. Your TeachAssist account isn't affected.</p>`}
    </section>
  `);
  account.querySelector("#refresh").addEventListener("click", async (e) => {
    const sub = e.currentTarget.querySelector("#refresh-sub");
    if (isDemo()) {
      sub.textContent = "Demo data is bundled — nothing to re-scrape.";
      return;
    }
    sub.textContent = "Refreshing…";
    try {
      const courses = await getCourses({ refresh: true });
      sub.textContent = `Updated — ${courses.length} course${courses.length === 1 ? "" : "s"}. Open the Courses tab.`;
    } catch (err) {
      sub.textContent = err.message || "Refresh failed.";
    }
  });
  account.querySelector("[data-signout]").addEventListener("click", () => {
    if (confirm("Sign out? Your saved login will be cleared from this device."))
      signOut();
  });
  account.querySelector("[data-delete-data]")?.addEventListener("click", async (e) => {
    const button = e.currentTarget;
    const note = account.querySelector(".delete-data-note");
    if (!confirm("Delete your data? This permanently removes your cloud backup (saved marks, notes, notebooks, calendar events, dreams, goals and name) and everything this app saved on this device, then signs you out. Your TeachAssist account isn't affected.")) return;
    const student = studentNumber();
    button.disabled = true;
    note.textContent = "Deleting…";
    if (!(await deleteCloudData())) {
      button.disabled = false;
      note.textContent = `Couldn't delete your cloud data right now. Try again, or email ${CONTACT_EMAIL}.`;
      return;
    }
    try {
      await deleteEvaluationPhotos({ studentNumber: student });
    } catch {
      button.disabled = false;
      note.textContent = "Your cloud backup was deleted. The photos on this device could not be deleted. Try again.";
      return;
    }
    forgetStudentData(student);
    if (student === studentNumber() && !isDemo()) signOut();
  });
  return account;
}

// ── Legal: policies and credits, so students (and parents) know who runs this.
const EXTERNAL = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>`;
export const MADE_BY = `<p class="made-by">Built by <a href="https://intelligentautomations.ca" target="_blank" rel="noopener">Intelligent Automations</a></p>`;

function legalCard() {
  const card = el(`
    <section class="card settings-group"><h2>Legal</h2>
      <p class="group-note">Visit our website, read our policies and see who made this app.</p>
      <div class="legal-links">
        <a href="https://teachassist.intelligentautomations.ca/" target="_blank" rel="noopener">Visit our website ${EXTERNAL}</a>
        <a href="legal/privacy.html" target="_blank" rel="noopener">Privacy Policy ${EXTERNAL}</a>
        <a href="legal/terms.html" target="_blank" rel="noopener">Terms of Service ${EXTERNAL}</a>
        <a href="legal/delete.html" target="_blank" rel="noopener">Delete your data ${EXTERNAL}</a>
        <button type="button" data-credits>Credits <span class="chevron"></span></button>
      </div>
    </section>`);
  card.querySelector("[data-credits]").onclick = () =>
    openSheet("Credits", el(`<div class="credits">
      <p><b>Developer</b><br><a href="https://intelligentautomations.ca" target="_blank" rel="noopener">Intelligent Automations</a>, Markham, Ontario</p>
      <p><b>Design</b><br>Ethan and Esaam</p>
      <p><b>Beta testers</b><br>Keshavan&nbsp;V., Aadavan&nbsp;M., Kavin&nbsp;S., Allen&nbsp;W., Rayaan&nbsp;S., Kiefer&nbsp;J., Zyam&nbsp;U., Aijay&nbsp;K. and Athieban&nbsp;B.</p>
      <p><b>Special thanks</b><br>Athiban, Mythil, Bhavik, Allen&nbsp;W., Derek&nbsp;M. and Cameron&nbsp;W.</p>
      <p class="muted small">An independent student project. Not affiliated with or endorsed by the York Region District School Board or the TeachAssist Foundation. Your official marks are always on TeachAssist.</p>
      <p class="muted small">Made with the Inter and JetBrains Mono fonts, and hosted on Cloudflare.</p>
      <p class="muted small">Questions: ${CONTACT_EMAIL}</p>
    </div>`));
  return card;
}

// ── Help & feedback: questions and bug reports go to the Google Form
// (or an email until the form's link is set in config.js).
function contactCard() {
  const href = CONTACT_FORM_URL || `mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent("TeachAssist app: question or bug")}`;
  const faq = [
    ["My marks look wrong or are missing", "Marks come straight from TeachAssist. If a teacher hides a course mark, we estimate it from the posted work and label it Estimated. Your official marks are always on TeachAssist."],
    ["Refreshing takes a long time", "Each refresh signs in to TeachAssist for you, which can take up to a minute when it's busy. Your last saved marks stay on screen meanwhile."],
    ["Who can see my marks?", "Only you, on this device. Turn on Hide grades (the eye button on your courses) when someone's looking over your shoulder."],
    ["I'm on a shared or school computer", "Sign out when you're done. Next time, tick \"This is a shared or school computer\" when you sign in, and nothing stays on the computer after you close the tab."],
    ["Is this the official TeachAssist?", "No. It's a free, student-run app that reads your TeachAssist marks. It isn't made by or connected to YRDSB."],
  ];
  const card = el(`
    <section class="card settings-group"><h2>Help & feedback</h2>
      <p class="group-note">Quick answers first. Still stuck? Tell us and we'll get back to you.</p>
      <div class="help-faq"></div>
      <p class="group-note help-warning">Please <b>don't</b> include your password, or screenshots that show your student number or marks.</p>
      <div class="legal-links">
        <a href="${escapeHtml(href)}"${CONTACT_FORM_URL ? ' target="_blank" rel="noopener"' : ""}>Contact us / report a bug ${EXTERNAL}</a>
      </div>
    </section>`);
  const list = card.querySelector(".help-faq");
  for (const [q, a] of faq) {
    const item = el(`<details class="help-q"><summary></summary><p></p></details>`);
    item.querySelector("summary").textContent = q;
    item.querySelector("p").textContent = a;
    list.append(item);
  }
  return card;
}
