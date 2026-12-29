// Linking Lichess runs in a popup that ends on our own page (/?lichess=linked or
// /?lichess=cancelled or /?oauth_error=lichess_*). Lichess serves Cross-Origin-Opener-Policy:
// same-origin, which severs the popup from its opener (no window.opener, and
// popup.closed reads true at once), so the result travels on a same-origin
// BroadcastChannel instead.
export const LICHESS_LINK_CHANNEL = "prepforge-lichess-link";

// The link result a landing URL carries, or null: { ok: true }, { ok: false, cancelled }
// or { ok: false, code }.
export function lichessLinkResult(href) {
  let url;
  try {
    url = new URL(String(href), "http://prepforge.local/");
  } catch {
    return null;
  }
  const outcome = url.searchParams.get("lichess");
  if (outcome === "linked") return { ok: true };
  if (outcome === "cancelled") return { ok: false, cancelled: true };
  const code = url.searchParams.get("oauth_error") || "";
  return code.startsWith("lichess_") ? { ok: false, code } : null;
}

// The popup's landing: tell the tab that opened it, then close. Returns true
// when the page closed itself; a window the browser will not close (a tab the
// user opened by hand) boots as a normal page.
export function reportLichessLink(win = window) {
  const result = lichessLinkResult(win.location.href);
  if (!result || typeof win.BroadcastChannel !== "function") return false;
  const channel = new win.BroadcastChannel(LICHESS_LINK_CHANNEL);
  channel.postMessage(result);
  channel.close();
  win.close();
  if (win.closed === true) return true;
  if (!result.code) {
    // Staying open: drop the marker so a reload does not report it again.
    const url = new URL(win.location.href);
    url.searchParams.delete("lichess");
    win.history.replaceState(win.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }
  return false;
}
