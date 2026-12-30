// The one way a page tells the server that something went wrong for good. What it
// sends lands in the server log (api/routers/clientlog.py). Best effort: it never
// throws back into the app and nothing waits for it.

// The entry script's name carries the build's hash, so a report names the build the
// page runs, which after a deploy may be the previous one. The server logs which
// build each release serves when it starts.
function pageBuild() {
  const entry = globalThis.document?.querySelector?.('script[type="module"][src*="/assets/index-"]');
  return entry?.src.split("/").pop();
}

export function sendReport(payload) {
  try {
    navigator.sendBeacon("/api/clientlog", new Blob([JSON.stringify({
      ...payload,
      // The server drops a body over 8 KB whole.
      message: payload.message?.slice(0, 1000), stack: payload.stack?.slice(0, 3000),
      build: pageBuild(), ua: navigator.userAgent, coi: !!self.crossOriginIsolated, t: Date.now(),
    })], { type: "application/json" }));
  } catch {
    /* best-effort, never throw from the reporter itself */
  }
}

const reported = new Set();

// Call it where the app gives up on something the user asked for and only the page
// would know: an edit the server refused, an engine that will not start. Not for what
// is retried. `kind` is a fixed word; one report per kind and message per page.
export function reportGivenUp(kind, error, { count } = {}) {
  const message = String(error?.message || error || "");
  const key = `${kind}\n${message}`;
  if (reported.has(key)) return;
  reported.add(key);
  sendReport({ kind, message, status: error?.status, count, stack: error?.stack });
}
