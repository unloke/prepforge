// Front-end error beacon and the crash guards that run at import time: an
// uncaught error or rejection is reported so we have a server-side window into
// browser crashes, and a tab opened before a deploy reloads once to pick up the
// renamed chunks. Both are best-effort and never throw back into the app.
import { reportGivenUp, sendReport } from "./problem-report.js";

window.addEventListener("error", (e) => {
  sendReport({
    kind: "error",
    message: String(e.message),
    src: e.filename,
    line: e.lineno,
    col: e.colno,
    stack: e.error && e.error.stack,
  });
});
// A deploy renames every hashed chunk, so a tab opened before it fails its next
// lazy import. Reload once to pick up the new build; the timestamp guard stops a
// loop when a chunk is genuinely missing (and no storage means no reload).
window.addEventListener("vite:preloadError", (e) => {
  const key = "prepforge.chunk_reload_at";
  try {
    if (Date.now() - (Number(sessionStorage.getItem(key)) || 0) < 60_000) {
      return reportGivenUp("chunk-missing", e.payload);
    }
    sessionStorage.setItem(key, String(Date.now()));
  } catch {
    return;
  }
  location.reload();
});
window.addEventListener("unhandledrejection", (e) => {
  sendReport({
    kind: "rejection",
    message: String((e.reason && e.reason.message) || e.reason),
    stack: e.reason && e.reason.stack,
  });
});
