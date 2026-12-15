// ============================================================================
// App lock — "TeachAssist has been locked."
// ----------------------------------------------------------------------------
// With "Lock App with Biometrics" on, app.html opens on its own lock screen
// (never the sign-in page). Unlock asks the device for Face ID, fingerprint or
// its passcode, then the app carries on loading right where it was.
//
// Two ways to lock, picked when the student turns it on:
//   • encrypted — the saved login is encrypted with a passkey (device-sign-in.js);
//     locked means this tab doesn't hold the unlocked copy. Real protection.
//   • check — for passkeys that can't encrypt: the device must verify the
//     student before the app shows. A privacy screen, not encryption.
//
// It locks on every fresh open (the unlocked state lives in this tab's
// sessionStorage) and after a minute in the background.
// ============================================================================

import {
  studentNumber,
  isDemo,
  isLoggedIn,
  canEnableDeviceSignIn,
  deviceSignInEnabled,
  deviceSignInLocked,
  enableDeviceSignIn,
  disableDeviceSignIn,
  sealDeviceSignIn,
  unlockDeviceSignInLocally,
} from "./ta-client.js";
import { isSharedDevice } from "./device-store.js";
import {
  createVerificationPasskey,
  verifyWithPasskey,
  deviceVerificationError,
} from "./device-sign-in.js";

const CHECK = "ta_app_lock"; // { version, student, id } — the "check" lock's passkey
const CHECK_UNLOCKED = "ta_app_lock_unlocked"; // this tab passed the check
const HIDDEN_AT = "ta_app_hidden_at"; // when this tab went to the background
export const AUTO_LOCK_MS = 60_000;

function checkRecord() {
  try {
    const record = JSON.parse(localStorage.getItem(CHECK));
    return record?.version === 1 && record.id && record.student === studentNumber() ? record : null;
  } catch { return null; }
}
const checkKey = (record) => `${record.student}:${record.id}`;

function available() {
  return !isDemo() && !isSharedDevice() && !!studentNumber();
}

/** "encrypted", "check", or "" when the lock is off. */
export function appLockMode() {
  if (!available()) return "";
  if (deviceSignInEnabled()) return "encrypted";
  return checkRecord() ? "check" : "";
}

export function appLockEnabled() {
  return !!appLockMode();
}

/** True while the lock screen must stay up. */
export function appLocked() {
  const mode = appLockMode();
  if (mode === "encrypted") return deviceSignInLocked();
  if (mode === "check") return isLoggedIn() && sessionStorage.getItem(CHECK_UNLOCKED) !== checkKey(checkRecord());
  return false;
}

/** Turn the lock on. Resolves to the mode used. */
export async function enableAppLock() {
  if (!available()) throw new Error("Sign in with your own TeachAssist account on your own device to lock the app.");
  const mode = appLockMode();
  if (mode) return mode;
  if (canEnableDeviceSignIn()) {
    try {
      await enableDeviceSignIn();
      localStorage.removeItem(CHECK);
      return "encrypted";
    } catch (error) {
      if (error?.code !== "TA_DEVICE_UNSUPPORTED") throw error;
      // The passkey was made but can't encrypt: use it as a plain check.
      if (error.credentialId) return saveCheck(error.credentialId);
    }
  }
  return saveCheck(await createVerificationPasskey());
}

function saveCheck(id) {
  const record = { version: 1, student: studentNumber(), id };
  localStorage.setItem(CHECK, JSON.stringify(record));
  sessionStorage.setItem(CHECK_UNLOCKED, checkKey(record)); // they just verified
  return "check";
}

export function disableAppLock() {
  if (deviceSignInEnabled()) disableDeviceSignIn();
  localStorage.removeItem(CHECK);
  sessionStorage.removeItem(CHECK_UNLOCKED);
}

/** Lock right now: forget this tab's unlock and reload onto the lock screen. */
export function lockApp() {
  if (!appLockEnabled()) return;
  sealLock();
  window.location.reload();
}

function sealLock() {
  sealDeviceSignIn();
  sessionStorage.removeItem(CHECK_UNLOCKED);
}

/** Face ID / fingerprint, then the app may show. */
export async function unlockApp() {
  if (deviceSignInLocked()) {
    await unlockDeviceSignInLocally();
    return;
  }
  const record = checkRecord();
  if (!record) return;
  await verifyWithPasskey(record.id);
  sessionStorage.setItem(CHECK_UNLOCKED, checkKey(record));
}

/** After a password sign-in, the student has proved who they are. */
export function markAppUnlocked() {
  if (isSharedDevice() || isDemo()) return;
  const raw = localStorage.getItem(CHECK);
  const record = checkRecord();
  if (record) sessionStorage.setItem(CHECK_UNLOCKED, checkKey(record));
  else if (raw) localStorage.removeItem(CHECK); // set up by a different student
}

// ---- The lock screen ----------------------------------------------------------
const FACE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8V6.5A2.5 2.5 0 0 1 6.5 4H8M16 4h1.5A2.5 2.5 0 0 1 20 6.5V8M20 16v1.5a2.5 2.5 0 0 1-2.5 2.5H16M8 20H6.5A2.5 2.5 0 0 1 4 17.5V16"/><path d="M9 9.5v1M15 9.5v1M12 9.5v3.2l-1 .6M9.4 15.4a4 4 0 0 0 5.2 0"/></svg>';
const LOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.8 19.5 5.6v5.9c0 4.7-3.2 8.1-7.5 9.7-4.3-1.6-7.5-5-7.5-9.7V5.6z"/><rect x="8.6" y="10.6" width="6.8" height="5.4" rx="1.3" fill="currentColor" stroke="none"/><path d="M10.1 10.6V9.3a1.9 1.9 0 0 1 3.8 0v1.3"/></svg>';

function lockScreen() {
  const root = document.createElement("div");
  root.className = "app-lock";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-labelledby", "app-lock-title");
  root.setAttribute("aria-describedby", "app-lock-body");
  root.tabIndex = -1;
  root.innerHTML = `
    <div class="app-lock-sky" aria-hidden="true"><span></span><span></span><span></span></div>
    <div class="app-lock-center">
      <div class="app-lock-emblem" aria-hidden="true">
        <span class="app-lock-ring"></span><span class="app-lock-ring app-lock-ring-2"></span>
        <span class="app-lock-core">${LOCK}</span>
      </div>
      <h1 id="app-lock-title">TeachAssist has been locked.</h1>
      <p id="app-lock-body">To protect your privacy, TeachAssist is locked behind your Face ID, fingerprint or screen lock. You can turn this off in Settings › Courses &amp; Privacy.</p>
      <button type="button" class="app-lock-unlock" data-unlock>${FACE}<span data-unlock-label>Unlock</span></button>
      <p class="app-lock-status" role="status" aria-live="polite" data-status></p>
      <a class="app-lock-alt" href="index.html?password">Use your TeachAssist password instead</a>
    </div>
    <footer class="app-lock-foot">
      <span class="app-lock-brand"><img src="icons/logo-176.webp" width="26" height="26" alt=""><b>TeachAssist</b></span>
      <small>Protected by your device’s Face ID, fingerprint or passcode.</small>
    </footer>`;
  return root;
}

/** Show the lock screen; resolves once the student has unlocked. */
function showLockScreen() {
  return new Promise((resolve) => {
    const html = document.documentElement;
    const shell = document.querySelector(".shell");
    const screen = lockScreen();
    const button = screen.querySelector("[data-unlock]");
    const label = screen.querySelector("[data-unlock-label]");
    const status = screen.querySelector("[data-status]");
    window.dispatchEvent(new Event("ta:lock"));
    html.classList.add("is-app-locked");
    const background = [shell, document.getElementById("modal-root"), document.getElementById("notice")].filter(Boolean);
    for (const node of background) node.inert = true;
    document.body.append(screen);
    requestAnimationFrame(() => screen.classList.add("is-in"));
    // Focus the dialog itself: screen readers start at the title, and no focus
    // ring flashes on the button before the student touches anything.
    screen.focus({ preventScroll: true });

    button.addEventListener("click", async () => {
      button.disabled = true;
      status.textContent = "";
      label.textContent = "Verifying…";
      try {
        await unlockApp();
        label.textContent = "Unlocked";
        screen.classList.add("is-unlocked");
        html.classList.remove("is-app-locked");
        for (const node of background) node.inert = false;
        const done = () => { screen.remove(); resolve(); };
        if (matchMedia("(prefers-reduced-motion: reduce)").matches || !html.classList.contains("m-on")) done();
        else setTimeout(done, 420);
      } catch (error) {
        status.textContent = `${deviceVerificationError(error)} Try again, or use your password.`;
        label.textContent = "Unlock";
        button.disabled = false;
        screen.querySelector(".app-lock-center").animate?.(
          [{ transform: "translateX(0)" }, { transform: "translateX(-8px)" }, { transform: "translateX(6px)" }, { transform: "translateX(0)" }],
          { duration: 320, easing: "ease-out" },
        );
      }
    });
  });
}

/**
 * Called first thing on app.html. Locks a tab that sat in the background too
 * long (even across a reload), then keeps the lock screen up until unlocked.
 */
export async function gateApp() {
  const hiddenAt = Number(sessionStorage.getItem(HIDDEN_AT));
  sessionStorage.removeItem(HIDDEN_AT);
  if (hiddenAt && Date.now() - hiddenAt >= AUTO_LOCK_MS && appLockEnabled()) sealLock();
  if (appLocked()) await showLockScreen();
}

/** Lock again after a minute away, and never show a locked page from the back/forward cache. */
export function watchAppLock() {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      // Keep the first moment it left: a reload while away mustn't reset the clock.
      if (!sessionStorage.getItem(HIDDEN_AT)) sessionStorage.setItem(HIDDEN_AT, String(Date.now()));
      return;
    }
    const hiddenAt = Number(sessionStorage.getItem(HIDDEN_AT));
    sessionStorage.removeItem(HIDDEN_AT);
    if (hiddenAt && Date.now() - hiddenAt >= AUTO_LOCK_MS && appLockEnabled() && !appLocked()) lockApp();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted && appLocked()) window.location.reload();
  });
}
