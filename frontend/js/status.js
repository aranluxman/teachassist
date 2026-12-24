// The "Is it working?" page: asks /api/health which part answers and says, in
// plain words, what that breaks and how the site owner fixes it.
import { requestSignal } from "./request-signal.js";

const REDEPLOY = "Cloudflare → Workers & Pages → teachassist → Deployments. On the newest one: ⋯ → Retry deployment.";
const SETTINGS = "Cloudflare → Workers & Pages → teachassist → Settings → Variables and secrets.";
const NEW_KEY = [
  "Go to aistudio.google.com/apikey and create a new key. Never post it or put it in the code.",
  `Open ${SETTINGS}`,
  "Edit GEMINI_API_KEY, paste the new key and save it as a Secret.",
  REDEPLOY,
];
const WAIT_GOOGLE = ["Wait a few minutes and check again.", "Still failing? See Google's status at aistudio.google.com/status."];
const TA_STEPS = [
  "Open ta.yrdsb.ca on your phone, using data instead of Wi-Fi.",
  "It doesn't load: TeachAssist is down for everyone. Nothing in this app can fix that. Wait for the school board.",
  "It loads fine: the board is blocking or dropping our server. Redeploying won't help. Ask the board's IT, or get help with the code.",
];

/** What each answer means: [label, explanation, owner steps]. */
export const PARTS = [
  { id: "teachassist", name: "TeachAssist (ta.yrdsb.ca)", ok: "Sign-in and mark updates can go through.", states: {
    timeout: ["Not answering", "The school board's server isn't answering ours, so nobody can sign in or refresh. Marks already saved on your device still open.", TA_STEPS],
    down: ["Down", "The school board's server is returning errors, so sign-in and refresh will fail. Marks already saved on your device still open.", TA_STEPS],
    blocked: ["Refusing us", "The school board's server is up but refusing our server, so sign-in and refresh will fail.", TA_STEPS],
  } },
  { id: "assistant", name: "Ask AI (Google Gemini)", ok: "The AI key works and a model is available.", states: {
    "not-set-up": ["Not set up", "The site has no AI key, so Ask AI can't answer.", NEW_KEY],
    "bad-key": ["Key rejected", "Google is rejecting the site's AI key, so Ask AI can't answer.", NEW_KEY],
    quota: ["Out of quota", "The AI has used up its free limit for now.", ["Wait: free limits reset every day.", "Happens often? Turn on billing in Google AI Studio, with a spending limit."]],
    "no-model": ["Model retired", "Google no longer offers the AI models this site uses.", [`Open ${SETTINGS}`, "Add GEMINI_MODEL with a current model name from ai.google.dev/gemini-api/docs/models.", REDEPLOY]],
    region: ["Wrong region", "Google is refusing requests from this server's location.", WAIT_GOOGLE],
    timeout: ["Not answering", "Google's AI isn't answering right now.", WAIT_GOOGLE],
    down: ["Down", "Google's AI is returning errors right now.", WAIT_GOOGLE],
  } },
  { id: "backup", name: "Cloud backup (Supabase)", ok: "Notes, goals and marks are backing up.", states: {
    "not-set-up": ["Not set up", "Nothing is backed up online. Everything still saves on your device.", [`Open ${SETTINGS}`, "Check SUPABASE_URL, SUPABASE_SERVICE_KEY (it starts with sb_secret_) and API_KEY are all there.", REDEPLOY]],
    down: ["Down", "Backup isn't answering. Everything still saves on your device and uploads later.", ["Open supabase.com and pick the project.", "If it says Paused, press Restore. Free projects pause when nobody uses them for a while.", "Wait a few minutes, then check again."]],
  } },
  { id: "limits", name: "Sign-in safety limits (Cloudflare KV)", ok: "Password-guessing protection is on.", states: {
    "not-set-up": ["Not connected", "Sign-in works, but its limits aren't shared between servers.", ["Cloudflare → Workers & Pages → teachassist → Settings → Bindings.", "Add a KV namespace binding named CHAT_LIMITS.", REDEPLOY]],
    down: ["Down", "Sign-in is paused because its safety check can't run.", ["Check cloudflarestatus.com for a KV problem.", "Free plans have a daily KV limit. It resets at midnight UTC."]],
  } },
];

function row(part, state) {
  const [label, text, steps] = state === "ok" ? ["Working", part.ok] : part.states[state] || ["Unknown", "This part gave an answer this page doesn't know."];
  const li = document.createElement("li");
  li.className = state === "ok" ? "is-ok" : "is-bad";
  const top = document.createElement("div");
  top.className = "check-top";
  const name = document.createElement("b"), badge = document.createElement("span"), p = document.createElement("p");
  name.textContent = part.name;
  badge.textContent = `${state === "ok" ? "✓" : "✕"} ${label}`;
  p.textContent = text;
  top.append(name, badge);
  li.append(top, p);
  if (steps) {
    const box = document.createElement("details"), title = document.createElement("summary"), list = document.createElement("ol");
    title.textContent = "How the site owner fixes this";
    for (const step of steps) list.append(Object.assign(document.createElement("li"), { textContent: step }));
    box.append(title, list);
    li.append(box);
  }
  return li;
}

async function check() {
  const list = document.getElementById("checks"), when = document.getElementById("when"), again = document.getElementById("again");
  again.disabled = true;
  list.setAttribute("aria-busy", "true");
  when.textContent = "Checking each part. This can take up to 10 seconds.";
  try {
    const res = await fetch("/api/health", { signal: requestSignal(20000), cache: "no-store" });
    const body = await res.json();
    if (!res.ok || !body?.checks) throw new Error();
    list.replaceChildren(...PARTS.map((part) => row(part, body.checks[part.id])));
    const broken = PARTS.filter((part) => body.checks[part.id] !== "ok").length;
    const time = new Date(body.checkedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    when.textContent = `${broken ? `${broken} of ${PARTS.length} parts ${broken === 1 ? "has" : "have"} a problem.` : "Everything is working."} Checked at ${time}; results are reused for a minute.`;
  } catch {
    list.replaceChildren(row({ id: "site", name: "Our server (Cloudflare)", states: {
      down: ["Not answering", "Your device couldn't get an answer from our server. Check your own internet first.", ["Open another website. If that fails too, it's your internet.", REDEPLOY, "Still broken after a recent update? In Deployments, find the last one that worked: ⋯ → Rollback to this deployment."]],
    } }, "down"));
    when.textContent = "The check itself couldn't run.";
  } finally {
    list.removeAttribute("aria-busy");
    again.disabled = false;
  }
}

if (typeof document !== "undefined") {
  document.getElementById("again").addEventListener("click", check);
  check();
}
