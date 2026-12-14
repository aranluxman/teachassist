/** Keep requests bounded on browsers that lack AbortSignal.timeout or .any. */
export function requestSignal(ms, parent) {
  if (parent?.aborted) return parent;
  if (typeof AbortSignal.timeout === "function" && (!parent || typeof AbortSignal.any === "function")) {
    const timeout = AbortSignal.timeout(ms);
    return parent ? AbortSignal.any([parent, timeout]) : timeout;
  }
  const controller = new AbortController();
  const abort = () => {
    clearTimeout(timer);
    parent?.removeEventListener("abort", abort);
    controller.abort();
  };
  const timer = setTimeout(abort, ms);
  timer.unref?.();
  parent?.addEventListener("abort", abort, { once: true });
  return controller.signal;
}
