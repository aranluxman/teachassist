// ============================================================================
// Where this browser keeps a student's things
// ----------------------------------------------------------------------------
// Normally localStorage: the sign-in, marks, settings and goals stay on this
// device until Sign Out / Delete my data.
//
// "This is a shared computer" at sign-in switches this tab to sessionStorage:
// everything lives only in this browser tab, and closing the tab clears it.
// The flag itself is kept in sessionStorage, so it ends with the tab too.
// ============================================================================

const FLAG = "ta_shared_device";

/** True when this tab signed in as "This is a shared computer". */
export function isSharedDevice() {
  try {
    return sessionStorage.getItem(FLAG) === "1";
  } catch {
    return false; // no sessionStorage (tests, locked-down browsers)
  }
}

/** Turn shared-computer mode on or off for this tab. */
export function setSharedDevice(on) {
  try {
    if (on) sessionStorage.setItem(FLAG, "1");
    else sessionStorage.removeItem(FLAG);
    if (on && !isSharedDevice()) throw new Error();
  } catch {
    // Never silently switch a shared-computer login to persistent storage.
    throw new Error("Browser storage is blocked. Allow storage for this tab before signing in.");
  }
}

/** The storage to use for this student's data right now. */
export function deviceStore() {
  return isSharedDevice() ? sessionStorage : localStorage;
}

/** Check access before showing a login or starting a protected dashboard. */
export function storageAvailable() {
  try {
    // Reading these properties can itself throw when site storage is disabled.
    localStorage.getItem(FLAG);
    sessionStorage.getItem(FLAG);
    return true;
  } catch { return false; }
}

/** New demo visits are tab-only. Honour a demo already open in an older version. */
export function demoSession() {
  try {
    return globalThis.sessionStorage?.getItem("ta_demo_mode") === "1" ||
      localStorage.getItem("ta_demo_mode") === "1";
  } catch { return false; }
}
