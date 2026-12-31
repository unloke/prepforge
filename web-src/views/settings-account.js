import { endDeletedSession } from "../core/account-deletion.js";
import { html } from "../html.js";
import { glyph, toolFace } from "../glyph.js";
import { modalDialog, openModal } from "../core/dialog.js";
import { authInputError } from "../auth-form.js";
import { isSubmitEnter } from "../enter-key.js";
// Settings → Account: the self-service side of the account backend — profile,
// password, data export and account deletion. The card reads top to bottom as
// "who you are → the chess accounts that are you → your data":
//   #settings-account-body  identity header (+ the password row when there is one)
//   #set-connections        linked Lichess accounts (static markup, settings.js)
//   #settings-account-data  export, then a folded danger zone
// Every action goes through the same api()/postJson() helpers (CSRF, error
// flattening) as the rest of the app.

// The API caps passwords at 200 characters (ChangePasswordRequest). Mirroring it
// here keeps a long passphrase from being rejected as an opaque "Request failed
// (422)" with no field named.
const PASSWORD_MAX = 200;

export function createAccountSection({
  appState,
  api,
  postJson,
  setStatus,
  showConfirmModal,
  signOut = async () => {},
  openAuthModal = () => {},
  refreshAuthStatus = async () => {},
  onReload = () => window.location.reload(),
  download = downloadBlob,
}) {
  let bound = false;

  function body() {
    return document.getElementById("settings-account-body");
  }

  function dataBody() {
    return document.getElementById("settings-account-data");
  }

  // One row of the account's menu.
  const item = (act, icon, label, tone = "") => html`<button type="button" class="btn acct-item ${tone}" data-acct="${act}">${glyph(icon)}${label}</button>`;

  // The avatar mark: first letter of the display name (or the email).
  function initialOf(text) {
    const first = Array.from(String(text || "").trim())[0] || "?";
    return first.toUpperCase();
  }

  function render() {
    const el = body();
    const data = dataBody();
    if (!el) return;
    if (!appState.signedIn || appState.guest) {
      el.innerHTML =
        html`<div class="acct-guest"><button type="button" class="btn sm primary" data-acct="register">Create account</button><button type="button" class="btn sm" data-acct="signin">Sign in</button></div>`;
      if (data) data.innerHTML = appState.signedIn ? dataHtml() : "";
      return;
    }
    const account = appState.account || {};
    const rawEmail = account.email || appState.accountUsername || "";
    const email = rawEmail;
    const displayName = account.displayName || "";
    const shownName = displayName
      ? displayName
      : rawEmail.split("@")[0] || "Your account";
    el.innerHTML =
      html`<div class="acct-id"><span class="acct-avatar" aria-hidden="true">${initialOf(displayName || rawEmail)}</span><div class="acct-id-text"><div class="acct-id-name"><b data-acct-name${displayName ? "" : html` class="is-placeholder"`}>${shownName}</b><button type="button" class="btn tool bare acct-edit" data-acct="rename">${toolFace("pen", account.hasPassword ? "Edit name and email" : "Edit name")}</button></div><div class="acct-id-email">${email}${account.hasPassword ? "" : " · Google"}</div></div></div>`;
    // Unit tests (and any host without the data slot) get everything in one place.
    if (data) data.innerHTML = dataHtml();
    else el.innerHTML += dataHtml();
  }

  function dataHtml() {
    return html`${appState.account?.hasPassword && !appState.guest ? item("password", "pen", "Change password") : ""}${item("export", "import", "Download your data")}${appState.guest ? "" : item("signout", "leave", "Sign out")}${item("delete", "bin", appState.guest ? "Delete data…" : "Delete account…", "danger")}`;
  }

  async function refresh() {
    render();
  }

  // ---- Actions -------------------------------------------------------------

  async function rename() {
    const current = (appState.account && appState.account.displayName) || "";
    const email = appState.account?.email || "";
    // A Google account's address is Google's to change.
    const own = !!appState.account?.hasPassword;
    const moved = (v) => own && v.email.trim().toLowerCase() !== email;
    const values = await formModal({
      title: own ? "Name and email" : "Display name",
      fields: [
        { name: "display_name", label: "Shown on shared repertoires and teams", value: current, maxLength: 120 },
        ...(own ? [
          { name: "email", label: "Email", type: "email", value: email, autocomplete: "email", maxLength: 254 },
          { name: "current_password", label: "Current password", type: "password", autocomplete: "current-password", maxLength: PASSWORD_MAX, when: moved },
        ] : []),
      ],
      okLabel: "Save",
      validate: (v) => {
        if (!moved(v)) return "";
        return authInputError("forgot", { email: v.email.trim() }) || (v.current_password ? "" : "Enter your current password.");
      },
      async submit({ display_name, ...v }) {
        if (moved(v)) {
          const me = await postJson("/api/auth/email", { email: v.email.trim(), current_password: v.current_password });
          appState.account = { ...(appState.account || {}), email: me.email };
        }
        const me = await api("/api/auth/me", {
          method: "PATCH",
          body: JSON.stringify({ display_name }),
        });
        appState.account = { ...(appState.account || {}), displayName: me.display_name || "" };
      },
    });
    if (!values) return;
    await refreshAuthStatus();
    render();
    setStatus("Saved");
  }

  async function changePassword() {
    const values = await formModal({
      title: "Change password",
      fields: [
        { name: "current_password", label: "Current password", type: "password", autocomplete: "current-password", maxLength: PASSWORD_MAX },
        { name: "new_password", label: "New password (8+ characters)", type: "password", autocomplete: "new-password", maxLength: PASSWORD_MAX },
        { name: "confirm", label: "Repeat new password", type: "password", autocomplete: "new-password", maxLength: PASSWORD_MAX },
      ],
      okLabel: "Change password",
      validate: (v) => {
        if (!v.current_password) return "Enter your current password.";
        if (v.new_password.length < 8) return "Use at least 8 characters.";
        if (v.new_password !== v.confirm) return "The two new passwords don't match.";
        return "";
      },
      submit: (v) =>
        postJson("/api/auth/password/change", {
          current_password: v.current_password,
          new_password: v.new_password,
        }),
    });
    if (values) setStatus("Password changed. Other devices signed out.");
  }

  async function exportData() {
    const owner = appState.accountUserId;
    const generation = appState.ownerGeneration;
    setStatus("Preparing your export…");
    const bundle = await api("/api/account/export", { responseType: "blob", timeoutMs: 300_000 });
    if (owner !== appState.accountUserId || generation !== appState.ownerGeneration) return;
    const stamp = new Date().toISOString().slice(0, 10);
    download(bundle, `prepforge-export-${stamp}.json`);
    setStatus("Export downloaded");
  }

  async function deleteAccount() {
    const owner = appState.accountUserId, generation = appState.ownerGeneration;
    const first = await showConfirmModal({
      title: appState.guest ? "Delete your data?" : "Delete your account?",
      body:
        "Your repertoires, games and training history are deleted. Teams you own pass to another member, and messages you left on others' repertoires stay without your name. This can't be undone.",
      okLabel: "Continue",
      cancelLabel: "Keep my account",
      tone: "danger",
    });
    if (!first) return;
    const own = !!appState.account?.hasPassword;
    await formModal({
      title: own ? "Enter your password to delete" : "Type DELETE to confirm",
      fields: [own
        ? { name: "current_password", label: "Current password", type: "password", autocomplete: "current-password", maxLength: PASSWORD_MAX }
        : { name: "confirm", label: "This cannot be undone", value: "", autocomplete: "off" }],
      okLabel: "Delete account",
      tone: "danger",
      validate: (v) => {
        if (own) return v.current_password ? "" : "Enter your current password.";
        return v.confirm === "DELETE" ? "" : "Type DELETE in capitals to confirm.";
      },
      submit: async (v) => {
        // Load the eraser before the irreversible request. Closing the dialog
        // while the request is in flight must not cancel cleanup.
        const { eraseAccountData } = await import("../account-cleanup.js");
        if (!owner || owner !== appState.accountUserId || generation !== appState.ownerGeneration) {
          throw new Error("Account changed. Reload and try again.");
        }
        await api("/api/account", { method: "DELETE", body: JSON.stringify({ account_id: owner, ...v }) });
        endDeletedSession(appState, owner);
        if (!await eraseAccountData(owner)) {
          window.alert("Account deleted. Some local data could not be removed. Clear this site's data in browser settings.");
        }
        if (appState.accountUserId === owner) {
          setStatus("Account deleted");
          onReload();
        }
      },
    });
  }

  const ACTIONS = {
    signin: () => openAuthModal("login"),
    register: () => openAuthModal("register"),
    rename,
    password: changePassword,
    export: exportData,
    signout: () => signOut(),
    delete: deleteAccount,
  };

  function bind() {
    const el = body();
    if (!el || bound) return;
    bound = true;
    const onClick = (event) => {
      const button = event.target.closest("[data-acct]");
      if (!button || button.disabled || button.getAttribute("aria-busy") === "true") return;
      const run = ACTIONS[button.dataset.acct];
      if (!run) return;
      // Busy, not disabled: a disabled button drops focus, and the dialog it
      // opens hands focus back to it on close.
      button.setAttribute("aria-busy", "true");
      Promise.resolve()
        .then(run)
        .catch((error) => setStatus(error.message || String(error), { severity: "error" }))
        .finally(() => {
          button.removeAttribute("aria-busy");
        });
    };
    el.addEventListener("click", onClick);
    dataBody()?.addEventListener("click", onClick);
  }

  // A small form dialog. With `submit`, the request runs inside the dialog so a
  // wrong current password (etc.) is shown in place instead of closing it.
  function formModal({ title, fields, okLabel = "OK", tone = "primary", validate = () => "", submit = null }) {
    return new Promise((resolve) => {
      const overlay = modalDialog();
      overlay.innerHTML =
        html`<h2 class="modal-title">${title}</h2><div class="modal-body">${fields
          .map(
            (f) =>
              html`<label class="modal-field"${f.when ? " hidden" : ""}><span>${f.label}</span><input name="${f.name}" type="${f.type || "text"}" value="${f.value || ""}"${f.maxLength ? html` maxlength="${f.maxLength}"` : ""} autocomplete="${f.autocomplete || "off"}" /></label>`,
          )}<p class="auth-error" data-form-error role="alert" hidden></p></div><div class="modal-footer"><button class="btn" data-form="cancel" type="button">Cancel</button><button class="btn ${tone === "danger" ? "danger" : "primary"}" data-form="ok" type="button">${okLabel}</button></div>`;
      const first = overlay.querySelector("input");
      const close = openModal(overlay, { initialFocus: first, onDismiss: () => finish(null) });
      first?.select?.();
      const errorEl = overlay.querySelector("[data-form-error]");
      const okBtn = overlay.querySelector('[data-form="ok"]');
      const showError = (msg) => {
        errorEl.textContent = msg || "";
        errorEl.hidden = !msg;
      };
      const collect = () => {
        const values = {};
        overlay.querySelectorAll("input").forEach((input) => {
          values[input.name] = input.value;
        });
        return values;
      };
      let finished = false;
      const finish = (values) => {
        if (finished) return;
        finished = true;
        close();
        resolve(values);
      };
      const confirm = async () => {
        if (finished || okBtn.disabled) return;
        const values = collect();
        const problem = validate(values);
        if (problem) return showError(problem);
        if (!submit) return finish(values);
        okBtn.disabled = true;
        try {
          await submit(values);
          finish(values);
        } catch (error) {
          showError(error.message || "Something went wrong.");
          okBtn.disabled = false;
        }
      };
      // A field asked for only when the others call for it.
      const conditional = fields.filter((f) => f.when);
      if (conditional.length) overlay.addEventListener("input", () => {
        const values = collect();
        for (const f of conditional) overlay.querySelector(`input[name="${f.name}"]`).closest("label").hidden = !f.when(values);
      });
      overlay.addEventListener("keydown", (event) => {
        if (isSubmitEnter(event) && event.target.tagName === "INPUT") {
          event.preventDefault();
          confirm();
        }
      });
      overlay.querySelector('[data-form="cancel"]').addEventListener("click", () => finish(null));
      okBtn.addEventListener("click", confirm);
    });
  }

  return { bind, render, refresh, actions: ACTIONS };
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
