// ============================================================================
// Ask AI (Guidance → Ask AI, #guidance/assistant): a school-focused study
// assistant. Questions go to this site's backend (POST /api/chat), which calls
// Google Gemini with the key kept on the server. Only this chat thread is
// sent, plus course marks and recent assessment scores (no teacher comments)
// while "Share my marks" is on for this visit.
// The thread is kept on this device only.
// ============================================================================

import { requestSignal } from "./request-signal.js";
import { el, escapeHtml, courseLabel } from "./courses.js";
import { categorySummary } from "./history.js";
import { getCourses, isDemo, loginScope, sessionToken, workerUrl, displayMark } from "./ta-client.js";
import { readStudentData, writeStudentData } from "./student-store.js";

const KEY = "assistant";
const MAX_KEEP = 40;
const MARK_SUGGESTIONS = [
  "What's my weakest category in each course?",
  "Which assessment hurt my mark the most?",
  "What should I focus on to raise my average?",
];
const SUGGESTIONS = [
  "Explain photosynthesis like I'm 12",
  "How do I write a strong thesis statement?",
  "Quiz me on French passé composé",
  "Make me a study plan for a math test in 5 days",
  "What courses do I need for engineering?",
];
// Photos a student can attach to a question (e.g. a worksheet or a maths
// problem). Each is shrunk in the browser before it is sent to the assistant.
const MAX_IMAGES = 3;
const IMAGE_MAX_DIM = 1280;
const IMAGE_QUALITY = 0.72;

const SEND = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12 20 4l-6 16-3-7z"/></svg>';
const SPARK = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.5c.5 4.6 2.9 7 9.5 9.5-6.6 2.5-9 4.9-9.5 9.5-.5-4.6-2.9-7-9.5-9.5 6.6-2.5 9-4.9 9.5-9.5z"/></svg>';
const CLIP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 7v9a4 4 0 0 0 8 0V6a2.5 2.5 0 0 0-5 0v9.5a1 1 0 0 0 2 0V7"/></svg>';
const CLOSE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

const readState = () => {
  const s = readStudentData(KEY, null);
  const messages = Array.isArray(s?.messages) ? s.messages.slice(-MAX_KEEP)
    .filter((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.text === "string")
    .map(forStorage) : [];
  return { messages, shareMarks: false };
};
// Photo data is never written to the device: it can be large and private. A
// saved message only remembers how many photos it had so the thread still reads
// correctly after a reload; the picture itself stays in memory for this visit.
const forStorage = (m) => {
  const o = { role: m.role, text: m.text };
  const count = m.images?.length || m.imageCount || 0;
  if (Number.isInteger(count) && count > 0 && count <= MAX_IMAGES) o.imageCount = count;
  return o;
};
const saveState = (s) => { try { writeStudentData(KEY, { messages: s.messages.slice(-MAX_KEEP).map(forStorage) }); } catch { /* device full */ } };

/**
 * Light formatting for replies: **bold**, `code`, "- " / "* " / "1. " lists
 * and paragraphs. Everything is escaped first, so no HTML from the model runs.
 */
export function formatReply(text) {
  const inline = (s) => escapeHtml(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>");
  const out = [];
  let list = null;
  const close = () => { if (list) { out.push(`</${list}>`); list = null; } };
  for (const raw of String(text || "").split("\n")) {
    const line = raw.trimEnd();
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const num = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || num) {
      const tag = bullet ? "ul" : "ol";
      if (list !== tag) { close(); out.push(`<${tag}>`); list = tag; }
      out.push(`<li>${inline((bullet || num)[1])}</li>`);
    } else if (!line.trim()) {
      close();
    } else {
      close();
      const h = /^#{1,4}\s+(.*)$/.exec(line);
      out.push(h ? `<p><b>${inline(h[1])}</b></p>` : `<p>${inline(line)}</p>`);
    }
  }
  close();
  return out.join("");
}

/**
 * A course's assessments as shared with the assistant: the newest 15, with
 * name, category, score, weight and date only. Teacher feedback stays here.
 */
export function shareableItems(course) {
  const evals = Array.isArray(course?.evaluations) ? course.evaluations : [];
  if (categorySummary(evals)) return [];
  return evals.slice(-15).flatMap((e) => {
    if (!e?.name) return [];
    let percent = Number.isFinite(e.percent) ? e.percent : null;
    if (percent == null && Array.isArray(e.strands)) {
      const p = e.strands.map((s) => s?.percent).filter(Number.isFinite);
      percent = p.length ? Math.round((p.reduce((a, b) => a + b, 0) / p.length) * 10) / 10 : null;
    }
    return [{ name: String(e.name).slice(0, 80), category: String(e.category || "").slice(0, 30), percent, weight: Number.isFinite(e.weight) ? e.weight : null, date: e.date || "" }];
  });
}

/** Never send a customized course name, teacher details or schedule. */
export function sharedCourses(courses) {
  return courses.slice(0, 12).map((c, i) => {
    const code = courseLabel({ code: c.code });
    const name = /^[A-Z]{3}\d[A-Z0-9]{1,2}$/.test(code) ? code : `Course ${i + 1}`;
    return { name, mark: displayMark(c), items: shareableItems(c) };
  });
}

/** Only the newest message can carry photos. Start with a student's turn. */
export function recentMessages(messages, contextStart) {
  const recent = messages.slice(Math.max(contextStart, messages.length - 12));
  if (recent[0]?.role === "assistant") recent.shift();
  return recent.map((m, i) => {
    const o = { role: m.role, text: m.text };
    if (i === recent.length - 1 && m.images?.length) o.images = m.images.map(({ mime, data }) => ({ mime, data }));
    return o;
  });
}

/** Ask the backend. Resolves { reply, remaining } or throws an Error with a friendly message. */
async function ask(messages, marks, active, signal) {
  for (let attempt = 0; attempt < 2; attempt++) {
    let token = sessionToken();
    if (!token || attempt) {
      await getCourses({ refresh: true }).catch(() => {});
      token = sessionToken();
    }
    if (!token || !active()) throw new Error("Sign in again to use the assistant.");
    let res;
    try {
      res = await fetch(`${workerUrl()}/api/chat`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ messages, ...(marks ? { marks } : {}) }),
        signal: requestSignal(30000, signal),
      });
    } catch { throw new Error("Couldn't reach the assistant. Check your connection and try again."); }
    if (!active()) throw new Error("Chat closed.");
    if (res.status === 401 && attempt === 0) continue;
    const raw = await res.text().catch(() => "");
    let data = {};
    try { data = JSON.parse(raw); } catch { /* an error page, not our JSON */ }
    // No message from our backend: say what came back so it can be traced.
    if (!res.ok) throw new Error(data.error || `The assistant couldn't answer right now (HTTP ${res.status}${raw.trimStart().startsWith("<") ? ", server error page" : ""}).`);
    if (typeof data.reply !== "string" || !data.reply.trim()) throw new Error("The assistant sent an empty answer. Try asking again.");
    return data;
  }
  throw new Error("Sign in again to use the assistant.");
}

/**
 * Shrink a photo in the browser to a modest JPEG before it's sent: smaller
 * uploads, and metadata like location is dropped. Resolves { mime, data, url }
 * where `data` is raw base64 and `url` is a data: URL for the on-screen thumb.
 */
async function compressImage(file) {
  let width, height, source;
  try {
    source = await createImageBitmap(file, { imageOrientation: "from-image" });
    width = source.width; height = source.height;
  } catch {
    // Older browsers: decode via an <img> and a FileReader data URL instead.
    const dataUrl = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => rej(new Error("read failed"));
      r.readAsDataURL(file);
    });
    source = await new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = () => rej(new Error("decode failed"));
      img.src = dataUrl;
    });
    width = source.naturalWidth; height = source.naturalHeight;
  }
  if (!width || !height) throw new Error("empty image");
  const scale = Math.min(1, IMAGE_MAX_DIM / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d");
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  source.close?.();
  let url = canvas.toDataURL("image/jpeg", IMAGE_QUALITY);
  // Very large photos can still be heavy at this quality; drop it once more.
  if (url.length > 1_400_000) url = canvas.toDataURL("image/jpeg", 0.55);
  const data = url.split(",")[1] || "";
  if (!data) throw new Error("encode failed");
  return { mime: "image/jpeg", data, url };
}

export async function renderAssistant(container, signal) {
  const account = loginScope();
  container.innerHTML = "";
  const nav = el(`<div class="detail-nav"><button class="back-btn">Guidance</button><div class="detail-titlewrap"><div class="detail-title">Ask AI</div><div class="detail-subtitle">Your study assistant</div></div><div></div></div>`);
  nav.querySelector(".back-btn").onclick = () => window.AppNav.toGuidance();
  container.append(nav);

  const state = readState();
  // Do not send messages from an earlier visit or sharing setting as context.
  let contextStart = state.messages.length;
  const app = el(`<section class="card ai-app" aria-label="AI assistant">
    <div class="ai-top">
      <label class="ai-share preference-row" for="ai-share-input">
        <span><b>Share my marks with Gemini</b><small>Includes course codes, marks and up to 15 recent assessments per course. Off each time you open this page.</small></span>
        <input id="ai-share-input" type="checkbox" role="switch" data-share>
      </label>
      <button type="button" class="ai-new" data-new>New chat</button>
    </div>
    <div class="ai-log" role="log" aria-live="polite"></div>
    <p class="ai-status small muted" role="status"></p>
    <form class="ai-form">
      <div class="ai-previews" data-previews hidden></div>
      <div class="ai-inputrow">
        <button type="button" class="ai-attach" data-attach aria-label="Attach a photo">${CLIP}</button>
        <label class="sr-only" for="ai-input">Ask a question</label>
        <textarea id="ai-input" rows="1" maxlength="2000" placeholder="Ask anything, or attach a photo…" enterkeyhint="send"></textarea>
        <button type="submit" class="ai-send" aria-label="Send">${SEND}</button>
      </div>
      <input type="file" class="sr-only" data-file accept="image/*" multiple tabindex="-1" aria-hidden="true">
    </form>
    <p class="ai-foot">Google Gemini receives your question, attached photos and up to 11 recent messages. Keep personal details out of messages and photos. Check answers with a teacher. <a href="legal/privacy.html#assistant" target="_blank" rel="noopener">What gets shared?</a></p>
  </section>`);
  container.append(app);
  const active = () => !signal?.aborted && app.isConnected && account === loginScope();

  const log = app.querySelector(".ai-log");
  const input = app.querySelector("textarea");
  const status = app.querySelector(".ai-status");
  const sendBtn = app.querySelector(".ai-send");
  const attachBtn = app.querySelector("[data-attach]");
  const fileInput = app.querySelector("[data-file]");
  const previews = app.querySelector("[data-previews]");
  const share = app.querySelector("[data-share]");
  share.checked = state.shareMarks;

  // Photos waiting to be sent with the next question (kept only in memory).
  let pending = [];

  const bubble = (m) => {
    const b = el(`<div class="ai-msg ai-${m.role}"></div>`);
    if (m.role === "assistant") {
      b.innerHTML = `<span class="ai-avatar" aria-hidden="true">${SPARK}</span><div class="ai-text">${formatReply(m.text)}</div>`;
      return b;
    }
    const stack = el(`<div class="ai-stack"></div>`);
    if (m.images?.length) {
      const shots = el(`<div class="ai-shots" data-n="${Math.min(m.images.length, 3)}"></div>`);
      for (const im of m.images) {
        const img = el(`<img class="ai-shot" alt="Photo you attached" loading="lazy">`);
        img.src = im.url;
        shots.append(img);
      }
      stack.append(shots);
    } else if (m.imageCount) {
      // The photo itself isn't kept on the device, so show a quiet marker.
      stack.append(el(`<div class="ai-shots-note">📷 ${m.imageCount} photo${m.imageCount === 1 ? "" : "s"} attached</div>`));
    }
    if (m.text) stack.append(Object.assign(document.createElement("div"), { className: "ai-text", textContent: m.text }));
    b.append(stack);
    return b;
  };
  const draw = () => {
    log.replaceChildren(...state.messages.map(bubble));
    if (!state.messages.length) {
      const hello = el(`<div class="ai-hello"><span class="ai-hello-icon" aria-hidden="true">${SPARK}</span><h2>What do you want to learn?</h2><p>I can explain concepts, help you plan essays, quiz you, and build study plans. I'll guide you instead of just giving answers.</p><div class="ai-chips"></div></div>`);
      (state.shareMarks ? [...MARK_SUGGESTIONS, ...SUGGESTIONS.slice(0, 2)] : SUGGESTIONS).forEach((q) => {
        const chip = el(`<button type="button" class="ai-chip"></button>`);
        chip.textContent = q;
        chip.onclick = () => send(q);
        hello.querySelector(".ai-chips").append(chip);
      });
      log.append(hello);
    }
    log.scrollTop = log.scrollHeight;
  };

  if (isDemo()) {
    input.disabled = sendBtn.disabled = attachBtn.disabled = true;
    status.textContent = "Sign in with your TeachAssist account to use the assistant (it isn't available in demo mode).";
  }

  let busy = false, preparing = false;
  const newChat = app.querySelector("[data-new]");
  const autosize = () => { input.style.height = "auto"; input.style.height = `${Math.min(input.scrollHeight, 160)}px`; };
  const updateComposer = () => {
    share.disabled = newChat.disabled = busy || preparing || isDemo();
    input.readOnly = busy;
    sendBtn.disabled = busy || preparing || isDemo() || (!input.value.trim() && !pending.length);
    attachBtn.disabled = busy || preparing || isDemo() || pending.length >= MAX_IMAGES;
    previews.hidden = !pending.length;
  };

  const drawPreviews = () => {
    previews.replaceChildren(...pending.map((p, i) => {
      const cell = el(`<div class="ai-preview"></div>`);
      const img = el(`<img alt="Photo to send" loading="lazy">`);
      img.src = p.url;
      const rm = el(`<button type="button" class="ai-preview-x" aria-label="Remove photo">${CLOSE}</button>`);
      rm.onclick = () => { pending.splice(i, 1); drawPreviews(); };
      cell.append(img, rm);
      return cell;
    }));
    updateComposer();
  };

  const addFiles = async (fileList) => {
    const imgs = [...fileList].filter((f) => f.type?.startsWith("image/"));
    if (!imgs.length || busy || preparing || isDemo() || !active()) return;
    preparing = true;
    updateComposer();
    let full = false;
    for (const f of imgs) {
      if (pending.length >= MAX_IMAGES) { full = true; break; }
      try { pending.push(await compressImage(f)); }
      catch { status.textContent = "Couldn't read that photo. A JPEG or PNG works best."; }
    }
    preparing = false;
    if (!active()) return;
    if (full) status.textContent = `You can attach up to ${MAX_IMAGES} photos per message.`;
    drawPreviews();
    input.focus();
  };

  const send = async (text) => {
    text = String(text || "").trim();
    const images = pending;
    if ((!text && !images.length) || busy || preparing || isDemo() || !active()) return;
    busy = true;
    status.textContent = "";
    pending = [];
    previews.replaceChildren();
    state.messages.push({ role: "user", text, ...(images.length ? { images } : {}) });
    input.value = "";
    autosize();
    updateComposer();
    draw();
    const typing = el(`<div class="ai-msg ai-assistant ai-typing"><span class="ai-avatar" aria-hidden="true">${SPARK}</span><div class="ai-text"><i></i><i></i><i></i><span class="sr-only">Thinking…</span></div></div>`);
    log.append(typing);
    log.scrollTop = log.scrollHeight;
    try {
      let marks = null;
      if (state.shareMarks) {
        const courses = await getCourses().catch(() => []);
        if (!active()) return;
        marks = sharedCourses(courses);
      }
      const outgoing = recentMessages(state.messages, contextStart);
      const { reply, remaining } = await ask(outgoing, marks, active, signal);
      if (!active()) return;
      state.messages.push({ role: "assistant", text: reply });
      if (state.messages.length > MAX_KEEP) {
        contextStart = Math.max(0, contextStart - (state.messages.length - MAX_KEEP));
        state.messages = state.messages.slice(-MAX_KEEP);
      }
      saveState(state);
      if (Number.isFinite(remaining) && remaining <= 5) status.textContent = `${remaining} question${remaining === 1 ? "" : "s"} left today.`;
    } catch (err) {
      if (!active()) return;
      // Put the question and its photos back so nothing is lost.
      state.messages.pop();
      input.value = text;
      pending = images;
      drawPreviews();
      autosize();
      status.textContent = err.message;
    } finally {
      typing.remove();
      busy = false;
      if (active()) { updateComposer(); draw(); }
    }
  };

  input.addEventListener("input", () => { autosize(); updateComposer(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(input.value); }
  });
  attachBtn.addEventListener("click", () => { if (!attachBtn.disabled) fileInput.click(); });
  fileInput.addEventListener("change", () => {
    // Copy the files out first: clearing the input empties the live FileList,
    // so reading it after resetting value would hand addFiles nothing.
    const files = [...fileInput.files];
    fileInput.value = "";
    addFiles(files);
  });
  // Let a student paste a screenshot straight into the box.
  input.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
    if (files.length) { e.preventDefault(); addFiles(files); }
  });
  app.querySelector(".ai-form").addEventListener("submit", (e) => { e.preventDefault(); send(input.value); });
  share.onchange = () => {
    state.shareMarks = share.checked;
    contextStart = state.messages.length;
    status.textContent = share.checked
      ? "New messages will include course marks, assessment names, scores, categories, weights and dates."
      : "Sharing is off. Earlier messages will stay on screen but won't be sent again.";
    if (!state.messages.length) draw();
  };
  newChat.onclick = () => {
    contextStart = 0;
    input.value = "";
    state.messages = [];
    state.shareMarks = false; // a new chat starts private again
    share.checked = false;
    pending = [];
    status.textContent = "";
    previews.replaceChildren();
    saveState(state);
    autosize();
    updateComposer();
    draw();
    input.focus();
  };
  updateComposer();
  draw();
}
