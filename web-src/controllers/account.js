import { explorerClient } from "../explorer-client.js";
import { html } from "../html.js";
import { createGuestSession } from "./guest-session.js";
import { storeSession, storedSession } from "./session-store.js";
import { authInputError, authReasonFor, authRequestError, cycleAuthFocus, isOpeningKeystroke, markInvalidFields, SLOW_SERVER_NOTE } from "../auth-form.js";
import { isPopoverOpen, menuKeys, modalDialog, openPopover } from "../core/dialog.js";
import { clearPendingAction, isPendingActionId, markAuthReturn, savePendingAction } from "../auth-gate.js";
import { ACCOUNT_HEADER } from "../core/api.js";
import { LICHESS_LINK_CHANNEL } from "../lichess-link.js";
import { isSubmitEnter } from "../enter-key.js";
import { OAUTH_ERROR_MESSAGES } from "../oauth-errors.js";

const LICHESS_KEY = "prepforge.lichess_username";
// After the guest dismisses the sign-in modal, a burst of 401s from the same
// action must not pop it straight back open.
const AUTH_PROMPT_COOLDOWN_MS = 10_000;

// The API caps passwords at 200 characters (ResetPasswordRequest). Mirroring it on
// the input keeps a long passphrase from being rejected as an opaque 422.
const PASSWORD_MAX = 200;

// Account/auth and Lichess connection UI live behind this controller so app.js
// does not also own the session boundary. The controller deliberately receives
// the app services it needs instead of importing the application singleton.
export function createAccountController({
  appState,
  api,
  postJson,
  setStatus,
  showConfirmModal,
  refreshAutoMaiaRating,
  onLichessConnected = () => {},
  onLichessAccountsChanged = () => {},
  onOpenSettings = () => {},
  // Settings → Account (profile, password, export, delete).
  onOpenAccount = () => onOpenSettings(),
  onReload = () => window.location.reload(),
  // R-03: sign-out must coordinate the local outbox first. The app owns the
  // outbox, so it hands in a hook that persists + flushes and reports how much
  // work could NOT be saved ({ pending }). Drafts are always kept locally under
  // this owner's key — never sent as another account.
  beforeSignOut = null,
  beforeSessionEnd = null, // an expired session cannot flush: this only writes the owner's outbox
  onOwnerChanged = () => {},
  onGuestStarted = async () => {}, // a visitor became a guest: load their (empty) workspace
  saveDeviceStrength = async () => {}, // picked on this device before there was a session to keep it
  onAccountKnown = () => {},
  onGuestAdopted = async () => {}, // the server moved a guest's work into the account they signed in to
}) {
  function getStoredLichessUsername() {
    try {
      return localStorage.getItem(LICHESS_KEY);
    } catch (_) {
      return null;
    }
  }

  function setLichessUsername(username) {
    const cleaned = (username || "").trim();
    appState.lichessUsername = cleaned || null;
    if (cleaned) {
      try {
        localStorage.setItem(LICHESS_KEY, cleaned);
      } catch (_) {
        /* ignore storage errors */
      }
    } else {
      try {
        localStorage.removeItem(LICHESS_KEY);
      } catch (_) {
        /* ignore storage errors */
      }
    }
    renderAccountChip();
    syncReplayControls();
    onLichessAccountsChanged();
    // The player's own strength feeds Maia's AUTO rating; resolve it (cached)
    // whenever the linked account changes. Fire-and-forget — AUTO falls back
    // until it lands.
    refreshAutoMaiaRating();
  }

  // The account chip represents the PrepForge session. A linked Lichess identity
  // is optional and remains a separate connection shown in the signed-in menu.
  // The account lives at the foot of the rail (avatar over name) and, on mobile where the rail is hidden, in the More
  // sheet. Both render from the same signed-in state.
  function renderAccountChip() {
    const chip = document.getElementById("account-chip");
    const label = document.getElementById("account-label");
    if (!chip || !label) return;
    const name = appState.accountUsername || appState.lichessUsername;
    const initial = name ? String(name).trim().charAt(0).toUpperCase() : "";
    const activeSession = appState.signedIn && !appState.sessionExpired && !appState.guest;
    const paintAvatar = (el) => {
      if (!el) return;
      el.classList.toggle("is-guest", !activeSession);
      if (activeSession && initial) el.textContent = initial;
    };
    // Until the session is read, whether this is an account is UNKNOWN, so the
    // marker stays off — see the boot hold above.
    document.body?.classList.toggle("is-guest", appState.authKnown === true && !activeSession);
    paintAvatar(document.getElementById("account-avatar"));
    paintAvatar(document.getElementById("sheet-account-avatar"));
    const sheetLabel = document.getElementById("sheet-account-label");
    const sheetItem = document.getElementById("sheet-account");
    if (activeSession) {
      chip.classList.add("is-connected");
      label.textContent = name || "Account";
      if (sheetLabel) sheetLabel.textContent = name || "Account";
      chip.setAttribute("aria-haspopup", "menu");
      chip.title = `Signed in as ${name || "your account"}`;
      if (sheetItem) {
        sheetItem.setAttribute("aria-haspopup", "menu");
        if (!sheetItem.hasAttribute("aria-expanded")) sheetItem.setAttribute("aria-expanded", "false");
      }
    } else if (appState.sessionExpired) {
      chip.classList.remove("is-connected");
      label.textContent = "Sign in";
      if (sheetLabel) sheetLabel.textContent = "Sign in";
      chip.removeAttribute("aria-haspopup");
      chip.setAttribute("aria-expanded", "false");
      chip.title = "Session ended — sign in again";
      if (sheetItem) {
        sheetItem.removeAttribute("aria-haspopup");
        sheetItem.removeAttribute("aria-expanded");
      }
    } else if (!appState.authKnown) {
      // The session is still being read. `!signedIn` here means UNKNOWN, not
      // "signed out", so the guest chip would be a guess that a signed-in
      // reload flashes. Say nothing instead (the label is empty in the markup).
      chip.classList.remove("is-connected");
      label.textContent = "";
      if (sheetLabel) sheetLabel.textContent = "";
      chip.removeAttribute("aria-haspopup");
      chip.setAttribute("aria-expanded", "false");
      chip.title = "Checking your session…";
      if (sheetItem) {
        sheetItem.removeAttribute("aria-haspopup");
        sheetItem.removeAttribute("aria-expanded");
      }
    } else {
      // A single action, not a menu. A guest has work to keep; a visitor may
      // have an account to come back to.
      const action = appState.guest ? "Sign up" : "Sign in";
      chip.classList.remove("is-connected");
      label.textContent = action;
      if (sheetLabel) sheetLabel.textContent = action;
      chip.removeAttribute("aria-haspopup");
      chip.setAttribute("aria-expanded", "false");
      chip.title = appState.guest ? "Guest work is kept for 30 days" : "Sign in";
      if (sheetItem) {
        sheetItem.removeAttribute("aria-haspopup");
        sheetItem.removeAttribute("aria-expanded");
      }
    }
  }

  // Which sign-in methods the server offers (Google when configured;
  // email/password always). Fetched once; drives the auth modal.
  async function refreshAuthProviders() {
    try {
      appState.authProviders = await api("/api/auth/providers");
    } catch (_) {
      appState.authProviders = { google: false, password: true };
    }
  }

  const ensureSession = createGuestSession({
    appState, postJson, setStatus, applySession, renderAccountChip, onGuestStarted, saveDeviceStrength,
    onExpired: () => handleAuthRequired(),
  });

  // What ties people together (teams) needs a name others can find: true for
  // an account, else the form that makes one. `pendingActionId` (auth-gate.js)
  // resumes the action after it.
  function requireAccount(reason, pendingActionId = null, pendingData = null) {
    const active = appState.signedIn && !appState.sessionExpired;
    if (active && !appState.guest) return true;
    openAuthModal(appState.sessionExpired ? "login" : "register", {
      notice: reason,
      pendingAction: pendingActionId,
      pendingData,
      onDismiss: appState.sessionExpired ? endExpiredSession : null,
    });
    return false;
  }

  let authDismissedAt = 0;
  let authSignedInPendingReload = false;

  function isAuthModalOpen() {
    return typeof document !== "undefined" && !!document.querySelector?.("dialog.auth-modal");
  }

  // An API call answered 401: show the sign-in modal with an explanation
  // instead of the backend's "not authenticated". Never stacks a second modal
  // and backs off right after the user closed one.
  function handleAuthRequired(reason = "", { pendingAction = null, pendingData = null } = {}) {
    if (isAuthModalOpen() || authSignedInPendingReload) return;
    // Nobody to sign in: a visitor gets a guest session, a guest whose session
    // is gone starts over.
    if (!appState.signedIn) return void ensureSession();
    if (appState.guest) return void endExpiredSession();
    if (!appState.sessionExpired) {
      appState.sessionExpired = true;
      closeAccountMenu();
      renderAccountChip();
    }
    const message = reason || "Session ended. Sign in again.";
    if (Date.now() - authDismissedAt < AUTH_PROMPT_COOLDOWN_MS) {
      setStatus(message, { severity: "warning" });
      return;
    }
    openAuthModal("login", {
      notice: message,
      pendingAction,
      pendingData,
      onDismiss: endExpiredSession,
    });
  }

  // The user closed the "session has ended" sign-in. Once the server confirms
  // it and the pending work is in the durable outbox, reload into the same
  // signed-out shell a sign-out shows. Unkept work keeps the page.
  async function endExpiredSession() {
    const status = await api("/api/auth/me").then(() => 200, (error) => error?.status);
    if (status !== 401) {
      if (status === 200 && appState.sessionExpired) {
        appState.sessionExpired = false;
        renderAccountChip();
      }
      return;
    }
    const kept = await Promise.resolve(beforeSessionEnd?.()).then((ok) => ok !== false, () => false);
    if (!kept) {
      setStatus("Session ended. Sign in to save your changes.", { severity: "error" });
      return;
    }
    storeSession(null);
    appState.sessionExpired = false;
    appState.signedIn = false;
    explorerClient?.resetAccount();
    appState.accountUserId = null;
    appState.ownerGeneration = (appState.ownerGeneration || 0) + 1;
    onOwnerChanged();
    onReload();
  }

  // The sign-in / create-account modal. Google (when configured) is the primary
  // path; email/password is the always-available fallback. Two recovery modes
  // share the shell: "forgot" asks for the email a reset link goes to, and
  // "reset" (opened from that link's ?reset_password=… token) sets the new
  // password.
  const AUTH_MODES = {
    login: { title: "Sign in", submit: "Sign in", busy: "Signing in…" },
    register: { title: "Create account", submit: "Create account", busy: "Creating account…" },
    forgot: { title: "Reset your password", submit: "Send reset link", busy: "Sending…" },
    reset: { title: "Choose a new password", submit: "Set password", busy: "Saving…" },
  };

  function openAuthModal(mode = "login", { resetToken = null, notice = "", pendingAction = null, pendingData = null, onDismiss = null } = {}) {
    if (authSignedInPendingReload) return;
    const existing = document.querySelector("dialog.auth-modal");
    if (existing) {
      // The modal registers a document-level keydown listener on open, so a bare
      // remove() here would orphan it. Replacing it is not a user dismissal:
      // this open decides the pending action below.
      if (typeof existing._closeAuthModal === "function") existing._closeAuthModal({ replaced: true });
      else existing.remove();
    }
    // An open showModal() <dialog> makes the rest of document.body inert (so an
    // auth popover on body cannot receive input) and stacks underneath it.
    document.querySelectorAll?.("dialog[open]:not(.auth-modal)")?.forEach((d) => d.close?.());
    // Remember the interrupted action so it resumes after the sign-in reload
    // (or the Google redirect). Opening without one clears any stale intent.
    if (isPendingActionId(pendingAction)) {
      const route = typeof window !== "undefined" ? window.location?.hash || "" : "";
      savePendingAction(pendingAction, { route, data: pendingData });
    } else {
      clearPendingAction();
    }
    // Dismissing hands focus back to whatever opened the modal.
    const opener = existing ? null : document.activeElement;
    // A manual popover, not a modal: the rail and tab bar stay usable through
    // its dim (styles.css), so it keeps its own Escape and outside press. The
    // page behind it is out of reach, by Tab and by screen reader alike.
    const page = document.getElementById?.("workspace-main");
    if (page) page.inert = true;
    const overlay = modalDialog("auth-modal", { popover: "manual", "aria-labelledby": "auth-modal-title" });
    const providers = appState.authProviders || { google: false, password: true };
    let token = resetToken;
    let renderSeq = 0;
    let submitting = false;
    let closed = false;
    let requestController = null;
    // Why the modal opened ("Sign in to start training"): shown on the sign-in
    // and create-account screens and kept across the toggle between them.
    const reason = String(notice || "");
    const render = (currentMode, { email = "", message = "" } = {}) => {
      requestController?.abort();
      requestController = null;
      renderSeq += 1;
      submitting = false;
      const spec = AUTH_MODES[currentMode] || AUTH_MODES.login;
      const signing = currentMode === "login" || currentMode === "register";
      const googleBlock =
        providers.google && signing
          ? html`<button class="btn auth-google" data-action="google" type="button"><svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z"/><path fill="#FBBC05" d="M10.5 28.6c-.5-1.4-.8-3-.8-4.6s.3-3.2.8-4.6l-7.9-6.1C1 16.6 0 20.2 0 24s1 7.4 2.7 10.7l7.8-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.5 2.3-6.2 0-11.5-4.1-13.4-9.8l-7.9 6.1C6.6 42.6 14.6 48 24 48z"/></svg>Continue with Google</button>
         <div class="auth-divider"><span>or use email</span></div>`
          : "";
      // The form's last field ends in the arrow that sends it.
      const field = (name, label, attrs, last) => {
        const input = html`<input id="auth-${name}" data-auth="${name}" ${attrs} />`;
        return html`<div class="modal-field"><label for="auth-${name}">${label}</label>${last
          ? html`<span class="field-go">${input}<button class="btn go" data-action="submit" type="button" title="${spec.submit}">${spec.submit}</button></span>` : input}</div>`;
      };
      const password = (name, label, autocomplete, last) => field(name, label, html`type="password" autocomplete="${autocomplete}"${currentMode === "reset" ? html` maxlength="${PASSWORD_MAX}"` : ""}`, last);
      const fields = currentMode === "reset"
        ? html`${password("password", "New password (8+ characters)", "new-password")}${password("confirm", "Repeat new password", "new-password", true)}`
        : html`${field("email", "Email", html`type="email" autocomplete="email" value="${email}"`, currentMode === "forgot")}${currentMode === "register" ? password("password", "Password (8+ characters)", "new-password", true)
          : currentMode === "login" ? password("password", "Password", "current-password", true) : ""}`;
      const forgotLink =
        currentMode === "login" && providers.password_reset !== false
          ? html`<button class="auth-link" data-action="forgot" type="button">Forgot password?</button>`
          : "";
      const secondary =
        currentMode === "login"
          ? "New here? Create account"
          : currentMode === "register"
            ? "Have an account? Sign in"
            : "Back to sign in";
      // The reason is the title: "Sign in to start training" over a second
      // "Sign in" said it twice.
      const title = reason && signing ? html`<h2 id="auth-modal-title" data-auth="reason">${authReasonFor(currentMode, reason)}</h2>` : html`<h2 id="auth-modal-title">${spec.title}</h2>`;
      overlay.innerHTML = html`
        <div class="modal-title auth-modal-title">
          ${title}
          <button class="auth-close" data-action="close" type="button" aria-label="Close" title="Close">×</button>
        </div>
        <div class="modal-body">
          ${googleBlock}
          ${fields}
          ${forgotLink}
          <p class="auth-notice" data-auth="notice" role="status"${message ? "" : " hidden"}>${message}</p>
          <p class="auth-error" data-auth="error" role="alert"></p>
        </div>
        <div class="auth-footer">
          <button class="auth-link auth-switch" data-action="toggle" type="button">${secondary}</button>
        </div>`;
      overlay.dataset.mode = currentMode;
      overlay.querySelector("input")?.focus();
    };
    // Sign-in / create-account screens show the reason as their title;
    // the recovery screens fall back to the plain notice slot.
    render(mode, { message: mode === "login" || mode === "register" ? "" : reason });
    document.body.appendChild(overlay);
    overlay.showPopover?.();
    // render() runs before the dialog is shown, so focus again now.
    overlay.querySelector("input")?.focus();

    // `signedIn`: closing because the sign-in succeeded (keep the pending
    // action for the reload). `replaced`: another openAuthModal takes over.
    // Anything else is the user walking away — drop the pending action.
    const close = ({ signedIn = false, replaced = false } = {}) => {
      if (closed) return;
      closed = true;
      if (page) page.inert = false;
      requestController?.abort();
      requestController = null;
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onOutsidePointer, true);
      overlay.hidePopover?.();
      overlay.remove();
      if (!signedIn && !replaced) {
        clearPendingAction();
        authDismissedAt = Date.now();
        if (opener?.isConnected && opener !== document.body && opener.getClientRects?.().length) opener.focus();
        if (onDismiss) void onDismiss();
      }
      // Abandoning a reset (Escape, overlay click, palette close) must scrub the
      // token from the URL too, or it stays bookmarkable/shareable in history.
      if (overlay.dataset.mode === "reset") clearResetParam();
    };
    // Tab/command-palette navigation uses this same teardown path.
    overlay._closeAuthModal = close;
    // The error line keeps its reserved space (styles.css .auth-error), so a
    // message appearing never makes the dialog jump.
    const showError = (msg) => {
      const el = overlay.querySelector('[data-auth="error"]');
      if (el) el.textContent = msg || "";
    };
    const value = (name) => overlay.querySelector(`[data-auth="${name}"]`)?.value ?? "";
    const submit = async () => {
      if (closed || submitting) return;
      const currentMode = overlay.dataset.mode;
      const email = value("email").trim();
      const password = value("password");
      const inputError = authInputError(currentMode, { email, password, confirm: value("confirm") });
      markInvalidFields(overlay, inputError, { email, password });
      if (inputError) {
        overlay.querySelector('[aria-invalid="true"]')?.focus();
        return showError(inputError);
      }
      submitting = true;
      requestController = new AbortController();
      const requestOptions = { signal: requestController.signal };
      const seq = renderSeq;
      const isCurrent = () => !closed && seq === renderSeq;
      showError("");
      const submitBtn = overlay.querySelector('[data-action="submit"]');
      const idleLabel = submitBtn?.textContent;
      // A slow server must not look like a dead button: the label says it is working.
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = AUTH_MODES[currentMode]?.busy || "Working…";
      }
      // A server waking from sleep takes up to a minute to answer the first request.
      const slowNote = setTimeout(() => {
        const note = overlay.querySelector('[data-auth="notice"]');
        if (!note || !isCurrent()) return;
        note.textContent = SLOW_SERVER_NOTE;
        note.hidden = false;
      }, 5000);
      try {
        if (currentMode === "forgot") {
          const result = await postJson("/api/auth/password/forgot", { email }, requestOptions);
          if (!isCurrent()) return;
          // Dev builds hand the token back (no mail server locally): go straight on.
          if (result && result.dev_reset_token) {
            token = result.dev_reset_token;
            render("reset", { message: "Development build: the reset link was opened for you." });
            return;
          }
          render("login", {
            email,
            message: "If that email has an account, a reset link is on its way.",
          });
          return;
        }
        if (currentMode === "reset") {
          await postJson("/api/auth/password/reset", { token, password }, requestOptions);
          if (!isCurrent()) return;
          clearResetParam();
          render("login", { message: "Password updated. Sign in with the new one." });
          return;
        }
        const endpoint = currentMode === "register" ? "/api/auth/register" : "/api/auth/login";
        const visiting = !appState.signedIn;
        const me = await postJson(endpoint, { email, password }, requestOptions);
        if (visiting && currentMode === "register") await saveDeviceStrength();
        if (!isCurrent()) return;
        authSignedInPendingReload = true;
        appState.sessionExpired = false;
        await applySession(me);
        authDismissedAt = Date.now();
        markAuthReturn({ href: window.location.href });
        close({ signedIn: true });
        renderAccountChip();
        // A fresh session changes every owner-scoped view — reload for a clean
        // slate; the pending action (if any) resumes after it.
        onReload();
      } catch (error) {
        if (!isCurrent()) return;
        if (currentMode === "reset" && error?.status === 400) resetExpired();
        else showError(authRequestError(error));
      } finally {
        clearTimeout(slowNote);
        const note = overlay.querySelector('[data-auth="notice"]');
        if (note?.textContent === SLOW_SERVER_NOTE) note.hidden = true;
        if (isCurrent()) {
          requestController = null;
          submitting = false;
          if (submitBtn) {
            submitBtn.disabled = false;
            submitBtn.textContent = idleLabel;
          }
        }
      }
    };
    const resetExpired = () => {
      clearResetParam();
      render("forgot", { message: "That link has expired. Get a new one." });
    };
    // Ask before a new password is typed twice, not after. Any other failure
    // leaves the form up: the reset itself will say.
    if (mode === "reset" && token) {
      const seq = renderSeq;
      Promise.resolve(postJson("/api/auth/password/reset/check", { token })).catch((error) => {
        if (error?.status === 400 && !closed && seq === renderSeq) resetExpired();
      });
    }
    const openedAt = typeof performance !== "undefined" ? performance.now() : 0;
    const onKey = (event) => {
      if (isOpeningKeystroke(event, openedAt) || event.isComposing) return;
      if (event.key === "Tab") return cycleAuthFocus(overlay, event);
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      } else if (isSubmitEnter(event) && !event.target?.closest?.("button")) {
        event.preventDefault();
        submit();
      }
    };
    // The backdrop is click-through (styles.css: rail tabs stay usable behind
    // the dim), so "click the backdrop to close" is detected at the document:
    // a press outside the dialog dismisses it, and the press still reaches
    // whatever it landed on.
    const onOutsidePointer = (event) => {
      if (event.target && !overlay.contains(event.target)) close();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onOutsidePointer, true);
    overlay.addEventListener("input", (event) => event.target.removeAttribute?.("aria-invalid"));
    overlay.addEventListener("click", (event) => {
      const action = event.target?.dataset?.action;
      const currentMode = overlay.dataset.mode;
      if (action === "close") {
        close();
      } else if (action === "google") {
        // The Google round trip lands on "/?signed_in=1"; the pending action
        // lives in sessionStorage and survives it.
        markAuthReturn({ href: window.location.href });
        window.location.assign("/api/auth/google/login");
      } else if (action === "forgot") {
        render("forgot", { email: value("email").trim() });
      } else if (action === "toggle") {
        if (currentMode === "reset") clearResetParam();
        render(currentMode === "login" ? "register" : "login", { email: value("email").trim() });
      } else if (action === "submit") {
        submit();
      }
    });
  }

  // The reset link lands on /?reset_password=<token>. Drop the token from the
  // address bar once used (or abandoned) so it is not bookmarked or shared.
  function clearResetParam() {
    try {
      const url = new URL(window.location.href);
      if (!url.searchParams.has("reset_password")) return;
      url.searchParams.delete("reset_password");
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    } catch (_) {
      /* ignore */
    }
  }

  // Boot hook: a reset link opens the modal in reset mode.
  function openResetFromUrl() {
    let token = null;
    try {
      token = new URL(window.location.href).searchParams.get("reset_password");
    } catch (_) {
      token = null;
    }
    if (!token) return false;
    openAuthModal("reset", { resetToken: token });
    return true;
  }

  // What the open menu is positioned against, and the observer that keeps it
  // there while the hover/focus rail grows or collapses underneath it.
  let menuAnchor = null;
  let railObserver = null;

  // Rail account: open beside the rail, bottom-aligned with the avatar.
  // Mobile (rail hidden, opened from the More sheet): sit above the tab bar.
  function positionAccountMenu() {
    const menu = document.getElementById("account-menu");
    if (!isPopoverOpen(menu) || !menuAnchor) return;
    const rect = menu.getBoundingClientRect();
    const cr = menuAnchor.getBoundingClientRect();
    let left;
    let top;
    if (cr.width > 0) {
      left = cr.right + 8;
      top = cr.bottom - rect.height;
    } else {
      // Sit just above the sheet's account item, so the menu never covers the
      // item that toggles it (the sheet grows as items are added).
      const item = document.getElementById("sheet-account")?.getBoundingClientRect();
      if (item && item.width > 0) {
        left = item.left;
        top = item.top - rect.height - 6;
      } else {
        left = (window.innerWidth - rect.width) / 2;
        top = window.innerHeight - rect.height - 74;
      }
    }
    left = Math.max(8, Math.min(left, window.innerWidth - rect.width - 8));
    top = Math.max(8, Math.min(top, window.innerHeight - rect.height - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  // The desktop rail expands as an overlay on hover / keyboard focus and
  // collapses once the pointer or focus moves into the menu. Re-anchor on
  // every rail size change so the menu tracks the trigger instead of hanging
  // at the expanded rail's edge.
  function followRailWidth(anchor) {
    stopFollowingRail();
    const rail = anchor?.closest?.(".rail");
    if (!rail || typeof ResizeObserver !== "function") return;
    railObserver = new ResizeObserver(() => positionAccountMenu());
    railObserver.observe(rail);
  }

  function stopFollowingRail() {
    if (railObserver) railObserver.disconnect();
    railObserver = null;
  }

  // No account → the chip is a single action. An account → it toggles the
  // account menu. `trigger` defaults to the rail chip; `anchor` only positions.
  function onAccountChipClick(anchor = null, { trigger = null } = {}) {
    // Unknown is not signed out: a sign-in form here would ask a signed-in
    // user to sign in again. Read the session instead.
    if (!appState.authKnown && !appState.signedIn) {
      setStatus("Checking your session…");
      void refreshAuthStatus();
      return;
    }
    if (!appState.signedIn || appState.sessionExpired || appState.guest) {
      openAuthModal(
        appState.guest ? "register" : "login",
        appState.sessionExpired
          ? { notice: "Session ended. Sign in again.", onDismiss: endExpiredSession }
          : undefined,
      );
      return;
    }
    toggleAccountMenu(anchor, { trigger });
  }

  function openAccountMenu(anchor = null, { trigger = null } = {}) {
    const chip = document.getElementById("account-chip");
    const menu = document.getElementById("account-menu");
    if (!chip || !menu) return;
    const name = appState.accountUsername || appState.lichessUsername || "your account";
    const lichessItem = appState.lichessUsername
      ? html`<div class="context-section">Lichess<span class="context-who">${appState.lichessUsername}</span></div>`
      : html`<button type="button" role="menuitem" data-action="connect-lichess">Connect Lichess</button>`;
    const items = [
      html`<div class="context-section">Signed in as<span class="context-who">${name}</span></div>`,
      lichessItem,
      // One entry: "Account" and "Settings" used to open the same page (the
      // Account card is the top of Settings), which read as a duplicate.
      html`<button type="button" role="menuitem" data-action="settings">Account &amp; settings</button>`,
      html`<button type="button" role="menuitem" data-action="signout">Sign out</button>`,
    ];
    menu.innerHTML = html`${items}`;
    const opener = trigger || chip;
    const close = openPopover(menu, {
      opener,
      onClose: () => {
        stopFollowingRail();
        menuAnchor = null;
        chip.setAttribute("aria-expanded", "false");
      },
    });
    menuAnchor = anchor || chip;
    positionAccountMenu();
    followRailWidth(menuAnchor);
    menu.querySelectorAll("button").forEach((button) => {
      button.addEventListener("click", () => handleAccountMenuAction(button.dataset.action));
    });
    menuKeys(menu, close);
    menu.querySelector('[role="menuitem"]')?.focus();
  }

  // A popover: Escape and a press outside close it natively, handing focus
  // back to the opener when it was in the menu.
  function closeAccountMenu() {
    const menu = document.getElementById("account-menu");
    if (isPopoverOpen(menu)) menu.hidePopover();
  }

  function isAccountMenuOpen() {
    return isPopoverOpen(document.getElementById("account-menu"));
  }

  function toggleAccountMenu(anchor = null, { trigger = null } = {}) {
    if (isAccountMenuOpen()) closeAccountMenu();
    else openAccountMenu(anchor, { trigger });
  }

  async function handleAccountMenuAction(action) {
    closeAccountMenu();
    if (action === "signout") {
      await signOut();
    } else if (action === "settings") {
      onOpenSettings();
    } else if (action === "account") {
      onOpenAccount();
    } else if (action === "connect-lichess") {
      startLichessOAuth();
    }
  }

  function applySession(me) {
    const id = me.id || null, guest = appState.guest && appState.accountUserId;
    if (appState.accountUserId !== id) explorerClient?.resetAccount();
    Object.assign(appState, { signedIn: !!id, accountUserId: id, guest: !!id && !me.email, accountUsername: me.display_name || me.email || null });
    appState.account = id ? {
      email: me.email || "", displayName: me.display_name || "", hasPassword: !!me.has_password,
      repertoireLimit: me.repertoire_limit ?? null, repertoireCount: me.repertoire_count ?? null,
    } : null;
    if (me.email) onAccountKnown(id);
    return guest && me.email && guest !== id ? onGuestAdopted(guest, id).catch(() => {}) : null;
  }

  // A reload opens on the last confirmed session; refreshAuthStatus confirms it.
  let sessionFromCache = false;
  function useStoredSession() {
    const me = storedSession();
    if (me) applySession(me);
    if (me) appState.authKnown = sessionFromCache = true;
    renderAccountChip();
    return !!me;
  }

  let authRetry = 0;
  async function refreshAuthStatus() {
    const previousOwner = appState.accountUserId;
    // The session is being read right now. Anything that renders "signed out" while
    // this is false is guessing, and a signed-in user sees that guess flash on reload.
    const unconfirmed = () => !appState.authKnown || sessionFromCache;
    let me = {};
    try {
      // Whoever the browser is signed in as, not whether it is still this page's account.
      me = await api("/api/auth/me", { headers: { [ACCOUNT_HEADER]: "" } });
    } catch (error) {
      if (error?.status !== 401) {
        // A server waking up or a dropped request is not an answer: the chip
        // would sit on "Checking your session…" for good. Ask again, backing off.
        renderAccountChip();
        if (unconfirmed()) {
          authRetry = Math.min(authRetry + 1, 5);
          setTimeout(() => { if (unconfirmed()) void refreshAuthStatus(); }, 1000 * 2 ** authRetry);
        }
        return;
      }
    }
    appState.sessionExpired = false;
    await applySession(me);
    storeSession(me);
    appState.authKnown = true;
    authRetry = 0;
    const wasCached = sessionFromCache;
    sessionFromCache = false;
    // A remembered session the server no longer holds: start over from its answer.
    if (previousOwner !== appState.accountUserId && wasCached) return void window.location.reload();
    if (previousOwner !== appState.accountUserId) {
      appState.ownerGeneration = (appState.ownerGeneration || 0) + 1;
      onOwnerChanged();
    }
    renderAccountChip();
  }

  async function signOut() {
    const confirmed = await showConfirmModal({
      title: "Sign out?",
      body: "Your work stays on your account.",
      okLabel: "Sign out", cancelLabel: "Stay signed in", tone: "danger",
    });
    if (!confirmed) return;
    // R-03: coordinate pending local work BEFORE the session ends, while the
    // flush can still authenticate. Whatever cannot be saved stays in the
    // durable outbox (owner-scoped) and replays on the next sign-in.
    let pending = 0;
    if (beforeSignOut) {
      try {
        const result = await beforeSignOut();
        pending = (result && result.pending) || 0;
      } catch (_) {
        // Coordination is best-effort; the drafts survive locally either way.
        pending = 0;
      }
    }
    if (pending > 0) {
      const changes = `${pending} unsaved change${pending === 1 ? "" : "s"}`;
      const proceed = await showConfirmModal({
        title: `Sign out with ${changes}?`,
        body: `${changes.replace(" unsaved", "")} will sync when you sign in here again.`,
        okLabel: "Sign out anyway", cancelLabel: "Stay signed in", tone: "danger",
      });
      if (!proceed) {
        setStatus(`Still signed in — ${changes} kept for the next sync.`, { severity: "warning" });
        return;
      }
    }
    try {
      await postJson("/api/auth/logout", {});
    } catch (_) {
      // The session was not rotated server-side; stay put and report the error.
      setStatus("Sign out failed. Try again.", { severity: "error" });
      return;
    }
    try {
      localStorage.removeItem(LICHESS_KEY);
    } catch (_) {
      /* ignore storage errors */
    }
    storeSession(null);
    applySession({});
    appState.ownerGeneration = (appState.ownerGeneration || 0) + 1;
    onOwnerChanged();
    setStatus("Signed out");
    onReload();
  }

  function syncReplayControls() {
    // Source summary lives only in the composer chips (paintGamesSource /
    // paintScoutSource) — no duplicate toolbar display.
    // A linked account or an added username is something to check.
    const btn = document.getElementById("lichess-compare-btn");
    if (btn) btn.disabled = !appState.lichessUsername && !appState.gamesExternalCount;
  }

  // Pull the server's stored Lichess connection state. The watcher remains in
  // app.js because it owns the finished-game toast and navigation callbacks.
  async function refreshLichessStatus() {
    explorerClient?.resetAccount();
    try {
      const status = await api("/api/lichess");
      const accounts = Array.isArray(status.accounts) ? status.accounts : [];
      appState.lichessAccounts = accounts;
      const primary = accounts.find((account) => account.is_primary) || accounts[0];
      setLichessUsername(primary ? primary.username : "");
      if (status.linked) onLichessConnected();
    } catch (_) {
      renderAccountChip();
    }
  }

  // The linked accounts, read after a link lands: the primary becomes the name.
  async function finishLichessLink() {
    explorerClient?.resetAccount();
    const status = await api("/api/lichess");
    if (!status.linked) return;
    const accounts = Array.isArray(status.accounts) ? status.accounts : [];
    appState.lichessAccounts = accounts;
    const primary = accounts.find((account) => account.is_primary) || accounts[0];
    setLichessUsername(primary ? primary.username : status.username || "");
    void refreshAuthStatus();
    onLichessConnected();
    setStatus(`Lichess: ${status.username}`);
  }

  // Open Lichess sign-in in a popup; its landing page reports back on a
  // BroadcastChannel (see lichess-link.js) the moment the link is saved.
  let linkChannel = null;
  function startLichessOAuth() {
    const w = 520;
    const h = 660;
    const left = window.screenX + Math.max(0, (window.outerWidth - w) / 2);
    const top = window.screenY + Math.max(0, (window.outerHeight - h) / 2);
    linkChannel?.close();
    const channel = new BroadcastChannel(LICHESS_LINK_CHANNEL);
    linkChannel = channel;
    channel.onmessage = (event) => {
      channel.close();
      if (linkChannel === channel) linkChannel = null;
      if (event.data?.ok) {
        finishLichessLink().catch((error) => setStatus(error.message, { severity: "error" }));
      } else if (event.data?.cancelled) {
        setStatus("");
      } else {
        setStatus(OAUTH_ERROR_MESSAGES[event.data?.code] || "Lichess connection failed. Try again.", { severity: "error" });
      }
    };
    // The window opens on the click itself (popup blockers); the link needs a
    // session to attach to, so a visitor's waits for theirs.
    const ready = appState.signedIn;
    const popup = window.open(
      ready ? "/api/lichess/login" : "about:blank",
      "lichess-oauth",
      `width=${w},height=${h},left=${left},top=${top}`,
    );
    setStatus("Opening Lichess sign-in...");
    if (!ready) void ensureSession().then((ok) => (ok ? popup?.location.assign("/api/lichess/login") : popup?.close()));
  }

  return {
    getStoredLichessUsername,
    setLichessUsername,
    renderAccountChip,
    refreshAuthProviders,
    ensureSession,
    requireAccount,
    handleAuthRequired,
    isAuthModalOpen,
    openAuthModal,
    openResetFromUrl,
    onAccountChipClick,
    openAccountMenu,
    closeAccountMenu,
    isAccountMenuOpen,
    toggleAccountMenu,
    handleAccountMenuAction,
    refreshAuthStatus,
    useStoredSession,
    authKnown: () => appState.authKnown === true,
    signOut,
    syncReplayControls,
    refreshLichessStatus,
    startLichessOAuth,
  };
}
