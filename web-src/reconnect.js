import { NO_ANSWER, OFFLINE } from "./api-errors.js";

// Back online: what failed for want of a connection loads by itself. A panel's
// own retry carries [data-reload]; the connection's own messages are over.
export function reloadOnReconnect(notices, { win = window, doc = document } = {}) {
  win.addEventListener("online", () => {
    notices.resolveStatus([OFFLINE, NO_ANSWER]);
    // One retry can replace another panel's button.
    for (const retry of doc.querySelectorAll("[data-reload]:not([hidden])")) if (retry.isConnected) retry.click();
  });
}
