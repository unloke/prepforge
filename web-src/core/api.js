import { appState, boards, notices } from "./state.js";
import { hooks } from "./hooks.js";
import { CSRF_HEADER, createCsrfTokenSource, headersWithCsrf, readCsrfCookie } from "../csrf.js";
import { withRequestDeadline } from "../sync-queue.js";
import { apiErrorMessage, plainError, reachServer } from "../api-errors.js";
import { AUTH_REQUIRED_MESSAGE, isAuthRequiredMessage, isSessionAuthFailure } from "../auth-gate.js";
import { ENGINE_PHASE_KEY } from "../engine/engine-ladder.js";

// Shown when a browser-only compute action (whole-game Analyze, Build → Generate)
// can't run because the browser engine is unavailable (page not cross-origin
// isolated). Both run browser-only — there is no server fallback.
export const BROWSER_ENGINE_UNAVAILABLE =
  "The engine can\'t run here. Open in Chrome or Edge.";

// Engine-loading lifecycle marks (dev/E2E timing only): records monotonic
// timestamps per (job) so the parallel init windows — Build runner import vs
// Maia ready, Analyze Stockfish vs Maia init — are observable without touching
// any engine result. No-op payload, never awaited by the pipeline.
const engineLifecycleMarks = new Map();
export function engineLifecycleMark(name, origin = performance.now()) {
  const at = Math.round(performance.now() - origin);
  if (!engineLifecycleMarks.has(name)) engineLifecycleMarks.set(name, []);
  engineLifecycleMarks.get(name).push(at);
  try {
    console.debug("[engine-lifecycle]", name, `${at}ms`);
    globalThis.localStorage?.setItem(ENGINE_PHASE_KEY, name);
  } catch (_) { /* logging only */ }
  return origin;
}
// True while a 401 is being turned into the sign-in modal, so the modal's own
// fallback warning can't loop back through here.
let routingAuthStatus = false;

// The status line of the notification stack (notices.js). "" or "Ready"
// clears it and resolves any status error.
export function setStatus(message, { severity = "info" } = {}) {
  const text = plainError(message);
  // A guest (or expired session) hit an account-only endpoint: the sign-in
  // modal with an explanation replaces the backend's "not authenticated".
  if (!routingAuthStatus && hooks.authRequired && isAuthRequiredMessage(text)) {
    routingAuthStatus = true;
    try {
      hooks.authRequired();
    } finally {
      routingAuthStatus = false;
    }
    return;
  }
  notices.status(text === "Ready" ? "" : text, { tone: severity });
}

export function setStatusError(message) {
  setStatus(message, { severity: "error" });
}

const getCsrfToken = createCsrfTokenSource();

async function yieldToBrowser(signal) {
  signal.throwIfAborted();
  await (globalThis.scheduler?.yield?.() ?? new Promise((resolve) => setTimeout(resolve, 0)));
  signal.throwIfAborted();
}

export async function api(path, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const { timeoutMs = method === "GET" ? 30_000 : 90_000, signal: callerSignal, responseType = "json", ...fetchOptions } = options;
  return withRequestDeadline(async (signal) => {
  // Merge caller headers over the JSON default, then attach the CSRF token on
  // unsafe methods (bootstrapping /api/csrf if the cookie isn't set yet). The
  // FastAPI backend 403s any unsafe request that doesn't echo the cookie.
  const headers = await reachServer(headersWithCsrf(
    method,
    { ...jsonHeaders(), [CLIENT_ID_HEADER]: OUTBOX_TAB_ID, ...(options.headers || {}) },
    getCsrfToken,
  ));
  signal.throwIfAborted();
  const response = await reachServer(fetch(path, {
    credentials: "same-origin",
    ...fetchOptions,
    signal,
    headers,
  }));
  if (response.ok && responseType === "blob") return reachServer(response.blob());
  const largeJson = response.ok && responseType === "large-json";
  const encodedSize = largeJson ? Number(response.headers.get("content-length")) : 0;
  // A small transfer doesn't need the extra Blob read; unknown sizes still use it.
  const blob = largeJson && !(encodedSize > 0 && encodedSize <= 32 * 1024)
    ? await reachServer(response.blob()) : null;
  // Read as text first so a non-JSON body (a 500 "Internal Server Error", a 502
  // from the proxy, an HTML error page) gets a plain message instead of a raw
  // "Unexpected token 'I' ... is not valid JSON" from response.json().
  const raw = await reachServer((blob ?? response).text());
  // Large Build loads leave room for paint/input between decoding, parsing,
  // and hydrating the tree. Use the decompressed body, not its transfer size.
  const yieldBytes = 1024 * 1024;
  const large = largeJson && ((blob?.size ?? raw.length) >= yieldBytes
    || (!blob && raw.length * 3 >= yieldBytes && /[\u0080-\uFFFF]/.test(raw) && new Blob([raw]).size >= yieldBytes));
  if (large) await yieldToBrowser(signal);
  let payload = {};
  if (raw) {
    try {
      payload = JSON.parse(raw);
    } catch (_) {
      if (!response.ok) {
        const err = new Error(apiErrorMessage(response.status));
        err.status = response.status;
        throw err;
      }
      throw new Error("The server sent something unreadable.");
    }
  }
  // Keep structured FastAPI detail for conflict recovery and flatten it for display.
  if (!response.ok) {
    const detail = payload.detail;
    // A session 401 reads as an explanation, not the backend's "not
    // authenticated"; setStatus turns it into the sign-in modal.
    const authRequired = isSessionAuthFailure(response.status, detail);
    const message = authRequired
      ? AUTH_REQUIRED_MESSAGE
      : apiErrorMessage(response.status, detail);
    const err = new Error(message);
    err.status = response.status; // lets callers (e.g. Build sync) tell 4xx from 5xx/network
    err.detail = detail;
    if (authRequired) err.authRequired = true;
    if (response.headers && typeof response.headers.get === "function") {
      err.retryAfter = response.headers.get("retry-after");
    }
    throw err;
  }
  if (large) await yieldToBrowser(signal);
  return payload;
  }, { signal: callerSignal, timeoutMs, method });
}

// This tab's id: the durable outbox's cross-tab lock (outbox.js) and the
// server's per-tab write attribution both use it.
export const OUTBOX_TAB_ID = Math.random().toString(36).slice(2);
// Sent on every request, so the server can tell which tab made each write.
const CLIENT_ID_HEADER = "X-PF-Client";
// The account this page shows. Another tab can sign someone else in under the
// same cookie; the server then answers 401 and the work waits for its owner.
export const ACCOUNT_HEADER = "X-PF-Account";

export function currentOwnerId() {
  return appState.accountUserId || null;
}

function jsonHeaders() {
  const owner = currentOwnerId();
  return { "Content-Type": "application/json", ...(owner ? { [ACCOUNT_HEADER]: owner } : {}) };
}

// For the requests a closing page sends with fetch's keepalive, outside api().
export function keepaliveHeaders() {
  const token = readCsrfCookie();
  return { ...jsonHeaders(), ...(token ? { [CSRF_HEADER]: token } : {}) };
}

export function downloadText(filename, mime, content) {
  const blob = new Blob([content], { type: mime || "text/plain" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename || "prepforge-export.txt";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

// The route state is authoritative, independent of entrance animation timing.
export function activeViewName() {
  return appState.currentView;
}

export function activeBoardController() {
  const name = activeViewName();
  if (name === "analyze") return boards.analysis || null;
  return boards[name] || null;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function localDateString(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// A server timestamp (UTC ISO) as the player's local calendar day. Timestamps
// without an offset are UTC too.
export function localDayOf(iso) {
  const raw = String(iso || "");
  if (!raw.includes("T")) return raw.slice(0, 10); // already a calendar day
  const stamp = /[zZ]$|[+-]\d\d:?\d\d$/.test(raw) ? raw : `${raw}Z`;
  const d = new Date(stamp);
  return Number.isNaN(d.getTime()) ? raw.slice(0, 10) : localDateString(d);
}

// A JSON POST. Feature rules about ordering or side effects belong to the
// feature: Build's tree writes go through build-write.js.
export async function postJson(path, body, options = {}) {
  return api(path, { method: "POST", body: JSON.stringify(body || {}), ...options });
}
