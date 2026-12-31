import { html } from "./html.js";
// The sign-in form's own rules: what it checks before posting and how it
// marks what is wrong. The modal itself lives in controllers/account.js.

// The gate reasons are phrased for the sign-in screen ("Sign in to start
// training"); on the create-account screen the same reason reads as an account
// invitation instead of telling a new user to sign in.
export function authReasonFor(mode, reason) {
  const text = String(reason || "");
  if (mode !== "register") return text;
  return text.replace(/^Sign in to /, "Create an account to ");
}

// Shape the server's EmailStr accepts: a local part, "@", and a dotted domain.
// `type="email"` alone lets "abc@x" through, which only fails after a round trip.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const SLOW_SERVER_NOTE = "Server starting. Try again in a minute.";

export function authRequestError(error, now = Date.now()) {
  if (error?.status !== 429) return error?.message || "Something went wrong.";
  const retry = error.retryAfter;
  const seconds = retry == null || String(retry).trim() === "" ? NaN
    : /^\d+$/.test(String(retry).trim()) ? Number(retry)
      : Math.ceil((Date.parse(retry) - now) / 1000);
  return Number.isFinite(seconds) && seconds > 0
    ? `Try again in ${seconds < 120 ? `${seconds} seconds` : `${Math.ceil(seconds / 60)} minutes`}.`
    : "Too many tries. Try again later.";
}

export function cycleAuthFocus(overlay, event) {
  const controls = [...overlay.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]')]
    .filter((el) => el.getClientRects().length);
  const index = controls.indexOf(document.activeElement);
  const next = event.shiftKey
    ? (index <= 0 ? controls.length - 1 : index - 1)
    : (index + 1) % controls.length;
  event.preventDefault();
  controls[next]?.focus();
}

// Client-side check before posting; returns the error line or "" when the form
// may be sent.
export function authInputError(mode, { email = "", password = "", confirm = "" } = {}) {
  if (mode === "forgot") {
    if (!email) return "Enter your email.";
    if (!EMAIL_SHAPE.test(email)) return "Enter a valid email address.";
    return "";
  }
  if (mode === "reset") {
    if (password.length < 8) return "Use at least 8 characters.";
    if (password !== confirm) return "The two passwords don't match.";
    return "";
  }
  if (!email || !password) return "Enter your email and password.";
  if (!EMAIL_SHAPE.test(email)) return "Enter a valid email address.";
  if (mode === "register" && password.length < 8) {
    return "Use at least 8 characters.";
  }
  return "";
}

// The key press that opened the modal (Enter in the command palette) is still
// bubbling to the document when the modal registers its own keydown listener.
// Events stamped before the modal opened belong to whatever opened it.
export function isOpeningKeystroke(event, openedAt) {
  const stamp = Number(event && event.timeStamp);
  return Number.isFinite(stamp) && stamp > 0 && stamp < openedAt;
}

// Each field that is wrong says so itself, not only the shared error line.
export function markInvalidFields(form, inputError, { email = "", password = "" } = {}) {
  const invalid = {
    email: !!inputError && (!email || /valid email/.test(inputError)),
    password: !!inputError && (!password || /at least 8/.test(inputError)),
    confirm: !!inputError && /don't match/.test(inputError),
  };
  for (const [name, bad] of Object.entries(invalid)) {
    const input = form.querySelector(`[data-auth="${name}"]`);
    if (bad) input?.setAttribute("aria-invalid", "true");
    else input?.removeAttribute("aria-invalid");
  }
}

/** Under the password box: show what was typed, reset it by email where the
 * server can send one, and say so before sign-up where it cannot. */
export function passwordHelp(mode, canReset) {
  if (mode === "forgot") return "";
  return html`<div class="auth-help"><button class="auth-link" data-action="reveal" type="button" aria-pressed="false">Show password</button>${
    mode === "login" && canReset ? html`<button class="auth-link" data-action="forgot" type="button">Forgot password?</button>` : ""}</div>${
    mode === "register" && !canReset ? html`<p class="auth-notice">Save your password: it can't be reset by email yet.</p>` : ""}`;
}

export function toggleReveal(button, form) {
  const shown = button.getAttribute("aria-pressed") !== "true";
  button.setAttribute("aria-pressed", String(shown));
  button.textContent = shown ? "Hide password" : "Show password";
  for (const input of form.querySelectorAll('[data-auth="password"], [data-auth="confirm"]')) input.type = shown ? "text" : "password";
}
