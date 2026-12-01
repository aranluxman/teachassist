// What the sign-in card shows while TeachAssist answers (it can take a while).

/**
 * The reassurance line under the steps, or "" for none.
 * `seconds` is how long the student has been waiting (0, 1, 2 …).
 */
export function slowMessage(seconds) {
  if (seconds >= 25) return "Still trying. TeachAssist is busy, so this can take a bit longer. Please keep this page open.";
  if (seconds >= 10) return "TeachAssist is slow right now. Hang tight, we're still signing you in.";
  return "";
}

/** Show the steps and start the clock. Returns { opening, stop }. */
export function startProgress(box) {
  const steps = [...box.querySelectorAll("li")];
  const slow = box.querySelector("p");
  const began = Date.now();
  const mark = (active) => steps.forEach((li, i) => {
    li.classList.toggle("is-done", i < active);
    li.classList.toggle("is-active", i === active);
  });
  const tick = () => {
    const text = slowMessage(Math.floor((Date.now() - began) / 1000));
    if (slow.textContent !== text) slow.textContent = text;
  };
  mark(0);
  tick();
  box.classList.remove("hidden");
  const timer = setInterval(tick, 1000);
  return {
    opening() { clearInterval(timer); slow.textContent = ""; mark(1); },
    stop() { clearInterval(timer); slow.textContent = ""; box.classList.add("hidden"); },
  };
}
