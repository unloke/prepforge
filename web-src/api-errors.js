// What a player reads when the network or the server fails. Every such error ends
// up as one of these three lines, whatever the browser or a proxy called it.
export const OFFLINE = "You're offline.";
export const NO_ANSWER = "The server is unavailable.";
const SERVER_FAULT = "The server had a problem.";

export const connectionMessage = (nav = globalThis.navigator) => (nav?.onLine === false ? OFFLINE : NO_ANSWER);

// A failed fetch is a TypeError with the browser's own wording. Its `status` stays
// unset: that is how the sync queues tell "never arrived" from a refusal.
export async function reachServer(promise) {
  try { return await promise; } catch (cause) {
    if (!(cause instanceof TypeError)) throw cause;
    throw new Error(connectionMessage(), { cause });
  }
}

// The same for text that never went through api(): Lichess reads, lazy chunks.
const RAW_NETWORK = /(?:TypeError: )?(?:(?:Failed to fetch|error loading) dynamically imported module|Importing a module script failed|Failed to fetch|Load failed|NetworkError when attempting to fetch resource)\.?(?::? ?https?:\S+)?/i;
export const plainError = (message) => String(message || "").replace(RAW_NETWORK, () => connectionMessage());

const sentence = (text) => text.trim().replace(/^[a-z]/, (letter) => letter.toUpperCase());

// FastAPI validation failures carry a list of { loc, msg } entries. Keep the
// field and explanation in the UI; callers still receive the original detail
// object on the Error for recovery flows such as revision conflicts.
export function apiErrorMessage(status, detail) {
  if (typeof detail === "string" && detail.trim()) return sentence(detail);
  if (detail && typeof detail.message === "string" && detail.message.trim()) return sentence(detail.message);
  if (Array.isArray(detail)) {
    const messages = detail.flatMap((entry) => {
      if (!entry || typeof entry.msg !== "string" || !entry.msg.trim()) return [];
      const path = Array.isArray(entry.loc)
        ? entry.loc.filter((part) => !["body", "query", "path", "header", "cookie"].includes(part)).join(".")
        : "";
      const field = path.replace(/_/g, " ").replace(/^./, (letter) => letter.toUpperCase());
      const message = entry.msg.trim()
        .replace(/^value error,\s*/i, "")
        .replace(/^value is not a valid email address:\s*/i, "Enter a valid email address. ");
      return [field ? `${field}: ${message}` : message];
    });
    if (messages.length) return [...new Set(messages)].join(" ");
  }
  // 502 to 504 are the proxy speaking: the app itself never answered.
  if (status >= 500) return status > 501 && status < 505 ? NO_ANSWER : SERVER_FAULT;
  return `Request failed (${status})`;
}
