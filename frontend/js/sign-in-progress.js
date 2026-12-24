// What the sign-in card shows while TeachAssist answers (it can take a while).
import { requestSignal } from "./request-signal.js";

/**
 * The reassurance line under the steps, or "" for none.
 * `seconds` is how long the student has been waiting (0, 1, 2 …).
 */
export function slowMessage(seconds) {
  if (seconds >= 25) return "Still trying. TeachAssist is busy, so this can take a bit longer. Please keep this page open.";
  if (seconds >= 10) return "TeachAssist is slow right now. Hang tight, we're still signing you in.";
  return "";
}

export const TA_DOWN = "TeachAssist's own server isn't answering right now, so this will probably fail. It isn't your password. Try again in a few minutes.";

/** True when our server says TeachAssist itself isn't answering. */
export async function teachAssistDown() {
  try {
    const res = await fetch("/api/health", { signal: requestSignal(12000) });
    const state = res.ok ? (await res.json())?.checks?.teachassist : "";
    return ["timeout", "down", "blocked"].includes(state);
  } catch { return false; }
}

/**
 * Show the steps and start the clock. Returns { opening, stop }.
 * After a few seconds of waiting it asks whether TeachAssist is down, so a
 * student isn't left guessing for the half minute a dead server takes to fail.
 */
export function startProgress(box, isDown = teachAssistDown) {
  const steps = [...box.querySelectorAll("li")];
  const slow = box.querySelector("p");
  const began = Date.now();
  let running = true, asked = false, down = false;
  const mark = (active) => steps.forEach((li, i) => {
    li.classList.toggle("is-done", i < active);
    li.classList.toggle("is-active", i === active);
  });
  const tick = () => {
    const waited = Math.floor((Date.now() - began) / 1000);
    if (waited >= 4 && !asked) {
      asked = true;
      isDown().then((answer) => { if (running && answer) { down = true; tick(); } });
    }
    const text = down ? TA_DOWN : slowMessage(waited);
    if (slow.textContent !== text) slow.textContent = text;
  };
  mark(0);
  tick();
  box.classList.remove("hidden");
  const timer = setInterval(tick, 1000);
  return {
    opening() { running = false; clearInterval(timer); slow.textContent = ""; mark(1); },
    stop() { running = false; clearInterval(timer); slow.textContent = ""; box.classList.add("hidden"); },
  };
}
