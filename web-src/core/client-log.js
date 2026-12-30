// Front-end error beacon and the crash guards that run at import time: an uncaught
// error or rejection is reported so we have a server-side window into browser
// crashes. Best-effort, and never throws back into the app.
import { reloadOnNewBuild } from "./chunk-reload.js";
import { sendReport } from "./problem-report.js";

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
reloadOnNewBuild();
window.addEventListener("unhandledrejection", (e) => {
  sendReport({
    kind: "rejection",
    message: String((e.reason && e.reason.message) || e.reason),
    stack: e.reason && e.reason.stack,
  });
});
