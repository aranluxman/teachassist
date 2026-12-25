// App shell boot: routing, tabs and screen rendering (moved out of app.html so the
// Content-Security-Policy can forbid inline scripts).
import "./site-address.js";
import { registerServiceWorker } from "./install.js";
import { startNotificationChecks } from "./notifications.js";
import { requireLogin, getCourses, readyCourses, hasLiveCourses, clearLegacyPasswords } from "./ta-client.js";
import { renderCourses, courseLabel, withoutPending, closeSheet } from "./courses.js";
import { renderSchoolMap } from "./schools.js";
import { parseRoute, go } from "./router.js";
import { applyTheme } from "./theme.js";
import { applyPreferences } from "./personalization.js";
import {
  initMotion,
  enterScreen,
  screenDirection,
  mountTabIndicator,
  playIntro,
} from "./motion.js";
import { initGlass } from "./glass.js";
import { initHaptics } from "./customize.js";
import { gateApp, appLocked, watchAppLock } from "./app-lock.js";
import { storageAvailable } from "./device-store.js";
import { fullCode } from "./subjects.js";

function applyStoredTheme() {
  applyTheme();
  applyPreferences();
}

// Keep the marks view independent of larger tools. Only the active route
// may mount a module after a slow download or an offline retry.
function lazyScreen(load, name) {
  return async (container, ...args) => {
    const { signal } = view;
    const pending = document.createElement("p");
    pending.setAttribute("role", "status");
    pending.className = "empty centered";
    pending.textContent = "Loading…";
    container.replaceChildren(pending);
    let module;
    try {
      module = await load();
    } catch {
      if (signal.aborted || !pending.isConnected) return;
      pending.textContent = "This page couldn't load. Check your connection and try again.";
      const retry = document.createElement("button");
      retry.className = "btn";
      retry.textContent = "Reload";
      retry.onclick = () => location.reload();
      pending.after(retry);
      return;
    }
    if (!signal.aborted && pending.isConnected && !appLocked()) return module[name](container, ...args);
  };
}

const renderProfile = lazyScreen(() => import("./profile.js"), "renderProfile");
const renderVolunteer = lazyScreen(() => import("./volunteer.js"), "renderVolunteer");
const renderNotes = lazyScreen(() => import("./notes.js"), "renderNotes");
const renderCalendar = lazyScreen(() => import("./calendar.js"), "renderCalendar");
const renderAssistant = lazyScreen(() => import("./assistant.js"), "renderAssistant");
const openCourseDetail = lazyScreen(() => import("./course-detail.js"), "openCourseDetail");
const renderGuidance = lazyScreen(() => import("./guidance.js"), "renderGuidance");
const renderDreams = lazyScreen(() => import("./dreams.js"), "renderDreams");
const renderSettings = lazyScreen(() => import("./settings.js"), "renderSettings");
const renderSettingsPage = lazyScreen(() => import("./settings.js"), "renderSettingsPage");

const screens = {
  profile: document.getElementById("screen-profile"),
  courses: document.getElementById("screen-courses"),
  detail: document.getElementById("screen-detail"),
  guidance: document.getElementById("screen-guidance"),
  dreams: document.getElementById("screen-dreams"),
  settings: document.getElementById("screen-settings"),
};
const tabbar = document.getElementById("tabbar");
const moveTabIndicator = mountTabIndicator(tabbar);
let currentScreen = null;

function showScreen(name) {
  // The new screen enters from the direction of travel through the tabs.
  const direction = screenDirection(currentScreen, name);
  currentScreen = name;
  for (const [k, elx] of Object.entries(screens)) elx.classList.toggle("hidden", k !== name);
  tabbar.querySelectorAll("button").forEach((b) =>
    (b.classList.toggle("active", b.dataset.tab === name), b.setAttribute("aria-current", b.dataset.tab === name ? "page" : "false"))
  );
  const tabbed = ["courses", "guidance", "dreams", "settings"].includes(name);
  tabbar.classList.toggle("hidden", !tabbed);
  if (tabbed) moveTabIndicator(tabbar.querySelector("button.active"));
  window.scrollTo(0, 0);
  enterScreen(screens[name], direction);
  // The screen's previous heading is about to be replaced. Focus the stable
  // landmark instead so keyboard navigation continues inside the chosen view.
  screens[name].tabIndex = -1;
  screens[name].focus({ preventScroll: true });
}

// Every screen has an address (#courses, #course/MTH1W1, #guidance/map…),
// so refresh, Back and bookmarks land where you were. AppNav only
// changes the hash; the hashchange handler does the rendering.
let pendingCourse = null;
let navigation = 0;
let view = null;
const courseRoute = (course) => fullCode(course) || courseLabel(course);
/** Opened from saved marks, or before its assignments arrived: redraw it with
 *  live marks when they come. If they can't, only a "Loading…" needs replacing. */
async function fillInWhenLoaded(course, arg, visit) {
  const settle = () => (course.evaluationsPending ? withoutPending(course) : null);
  const full = await getCourses().then((all) => all.find((c) => c.code === course.code) || settle(), settle);
  if (!full) return;
  const here = parseRoute(location.hash);
  if (visit === navigation && currentScreen === "detail" && here.screen === "course" && here.arg === arg) openCourseDetail(screens.detail, full, view.signal);
}
async function render({ screen, arg }) {
  const visit = ++navigation;
  closeSheet();
  view?.abort();
  view = new AbortController();
  const { signal } = view;
  const selected = pendingCourse;
  pendingCourse = null;
  if (screen === "course") {
    const code = arg.toUpperCase();
    let saved = false;
    let course = selected && courseRoute(selected) === code ? selected : null;
    if (!course) {
      // A reload or bookmark opens on the saved marks, then fills in live ones.
      const courses = await readyCourses().catch(() => []);
      if (visit !== navigation || appLocked()) return;
      // Preserve section numbers in new links and still accept older short codes.
      const find = (list) => list.find((c) => courseRoute(c) === code) || list.find((c) => courseLabel(c) === code);
      course = find(courses);
      saved = !hasLiveCourses();
      if (!course && saved) { // newer than the saved copy
        course = find(await getCourses().catch(() => []));
        if (visit !== navigation || appLocked()) return;
      }
    }
    if (!course) { go("courses", "", { replace: true }); return render({ screen: "courses" }); }
    showScreen("detail");
    if (course.evaluationsPending || saved) fillInWhenLoaded(course, arg, visit);
    return openCourseDetail(screens.detail, course, signal);
  }
  showScreen(screen);
  const target = screens[screen];
  // First visit to a tab: fireworks and stars, once.
  if (["courses", "guidance", "dreams", "settings"].includes(screen) && !arg) setTimeout(() => { if (!signal.aborted) playIntro(screen); }, 250);
  if (screen === "guidance") {
    if (arg === "map") return renderSchoolMap(target, signal);
    if (arg === "volunteer") return renderVolunteer(target);
    if (arg === "notes") return renderNotes(target, signal);
    if (arg === "calendar") return renderCalendar(target, signal);
    if (arg === "assistant") return renderAssistant(target, signal);
    return renderGuidance(target, signal);
  }
  if (screen === "settings" && arg) return renderSettingsPage(target, arg);
  return ({ courses: renderCourses, profile: renderProfile, dreams: renderDreams, settings: renderSettings })[screen](target);
}
const navigate = (screen, arg = "") => { if (!go(screen, arg)) return render({ screen, arg }); };


window.AppNav = {
  go: navigate,
  toProfile: () => navigate("profile"),
  toCourses: () => navigate("courses"),
  toGuidance: (view = "") => navigate("guidance", typeof view === "string" ? view : ""),
  toDreams: () => navigate("dreams"),
  // toSettings("notifications") opens that Settings page (#settings/notifications).
  toSettings: (view = "") => navigate("settings", typeof view === "string" ? view : ""),
  toDetail: (course) => { pendingCourse = course; return navigate("course", courseRoute(course)); },
};

tabbar.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-tab]");
  if (!btn) return;
  ({
    courses: window.AppNav.toCourses,
    guidance: window.AppNav.toGuidance,
    dreams: window.AppNav.toDreams,
    settings: window.AppNav.toSettings,
  })[btn.dataset.tab]();
});

const notice = document.getElementById("notice");
notice.querySelector("button").onclick = () => notice.classList.add("hidden");
window.addEventListener("ta:notice", e => {
  notice.querySelector("b").textContent = e.detail.title;
  notice.querySelector("p").textContent = e.detail.body;
  notice.classList.remove("hidden");
});
// Sticky sub-headers sit at the very top now that each screen draws
// its own header.
document.documentElement.style.setProperty("--topbar-actual", "0px");
// Keep the sliding tab pill aligned when the viewport changes size.
window.addEventListener("resize", () =>
  moveTabIndicator(tabbar.querySelector("button.active")),
);

(async () => {
  // Locked? The lock screen comes first, in the student's own theme, and the
  // app only loads once they unlock — never via the sign-in page.
  if (!storageAvailable()) {
    screens.courses.textContent = "Allow site storage in your browser and reload to open the dashboard.";
    tabbar.classList.add("hidden");
    return;
  }
  clearLegacyPasswords();
  applyStoredTheme();
  initMotion();
  registerServiceWorker();
  await gateApp();
  if (!requireLogin()) return;
  watchAppLock();
  window.addEventListener("ta:lock", closeSheet);
  window.addEventListener("hashchange", () => { if (!appLocked()) render(parseRoute(location.hash)); });
  initGlass();
  initHaptics();
  startNotificationChecks();
  if (!location.hash) history.replaceState(null, "", "#courses");
  await render(parseRoute(location.hash));
  requestAnimationFrame(() =>
    moveTabIndicator(tabbar.querySelector("button.active")),
  );
})();
