import { html } from "../html.js";
import { modalDialog, openModal } from "../core/dialog.js";

export function formatDay(iso) {
  if (!iso) return "";
  const s = String(iso);
  const d = new Date(/T.*(Z|[+-]\d\d:?\d\d)$/.test(s) ? s : `${s}Z`);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function resolveInviteUrl(origin, status) {
  if (!status || !status.exists || !status.url) return null;
  const base = String(origin || "").replace(/\/$/, "");
  return status.url.startsWith("http") ? status.url : `${base}${status.url}`;
}

function inviteNote(status) {
  const expires = formatDay(status?.expires_at);
  if (expires) return `Invite link active · expires ${expires}`;
  const since = formatDay(status?.created_at);
  return since ? `Invite link active · created ${since}` : "Invite link active";
}

export function inviteDialogModel({ status, url }) {
  if (status?.exists && url) {
    return {
      state: "known",
      note: inviteNote(status),
      url,
      actions: [
        { id: "revoke", label: "Revoke link", kind: "danger-quiet" },
        { id: "generate", label: "Rotate link", kind: "ghost" },
        { id: "done", label: "Done", kind: "ghost" },
        { id: "copy", label: "Copy link", kind: "primary" },
      ],
    };
  }
  return {
    state: "none",
    note: "No invite link yet",
    url: null,
    actions: [
      { id: "done", label: "Close", kind: "ghost" },
      { id: "generate", label: "Generate link", kind: "primary" },
    ],
  };
}

export function inviteDialogBodyHtml(model) {
  const field = model.url
    ? html`<label class="modal-field">
            <span>Invite link</span>
            <input type="text" value="${model.url}" data-invite-url readonly />
          </label>`
    : "";
  const buttons = model.actions
    .map((a) => html`<button class="btn ${a.kind}" data-action="${a.id}" type="button">${a.label}</button>`);
  const done = model.actions.find((a) => a.id === "done");
  return html`
        <div class="modal-title">Team invite link${done ? html`<button class="invite-done" data-action="done" type="button">${done.label}</button>` : ""}</div>
        <div class="modal-body">
          ${model.state === "known" && model.note ? html`<p class="modal-note muted" data-invite-note>${model.note}</p>` : ""}
          ${field}
        </div>
        <div class="modal-footer">${buttons}</div>`;
}

export function paintTeamInviteFooter(foot, status, { origin = "", copyText = null, setStatus = () => {}, onManage = null } = {}) {
  if (!foot) return;
  if (!status || !status.exists) {
    foot.hidden = true;
    foot.innerHTML = "";
    return;
  }
  const url = resolveInviteUrl(origin, status);
  const expiresDay = formatDay(status.expires_at);
  const when = expiresDay ? ` · expires ${expiresDay}` : "";
  foot.innerHTML = url
    ? html`<span class="tif-meta"><i class="tif-dot" aria-hidden="true"></i><span>Invite link active${when}</span><code class="tif-url">${url}</code></span><span class="tif-actions"><button type="button" class="btn sm" data-invite-foot-copy>Copy link</button>${onManage ? html`<button type="button" class="btn ghost sm" data-invite-foot-manage>Manage</button>` : ""}</span>`
    : html`Invite link active${when}`;
  foot.hidden = false;
  foot.querySelector?.("[data-invite-foot-copy]")?.addEventListener("click", () => {
    if (!url || !copyText) return;
    void Promise.resolve(copyText(url)).then(() => setStatus("Invite link copied")).catch(() => {});
  });
  foot.querySelector?.("[data-invite-foot-manage]")?.addEventListener("click", () => onManage?.());
}

export async function runInviteDialog(teamId, {
  api,
  postJson,
  origin,
  copyText,
  confirm,
  setStatus,
  setStatusError,
  ui,
}) {
  const path = `/api/teams/${encodeURIComponent(teamId)}/invite`;
  let status;
  try {
    status = await api(path);
  } catch (error) {
    ui.close();
    setStatusError(error.message);
    return status;
  }
  let url = resolveInviteUrl(origin, status);
  const copy = async () => {
    if (!url) return false;
    try {
      await copyText(url);
      setStatus("Invite link copied");
      return true;
    } catch (_) {
      return false;
    }
  };
  const publish = () => ui.status?.(status);
  try {
    for (;;) {
      ui.render(inviteDialogModel({ status, url, teamId }));
      publish();
      const action = await ui.nextAction();
      if (action === "copy") {
        if (!(await copy())) ui.selectUrl?.();
        continue;
      }
      if (action === "generate") {
        if (status.exists) {
          const ok = await confirm({
            title: "Rotate invite link?",
            body: "The current link stops working immediately. Anyone you already sent it to will need the new one.",
            okLabel: "Rotate link",
            tone: "danger",
          });
          if (!ok) continue;
        }
        let payload;
        try {
          payload = await postJson(path, {});
        } catch (error) {
          setStatusError(error.message);
          continue;
        }
        const mintedAt = new Date().toISOString();
        try {
          status = await api(path);
        } catch (_) {
          status = {
            exists: true,
            code: payload.code,
            url: payload.url,
            created_at: mintedAt,
            expires_at: payload.expires_at ?? null,
          };
        }
        if (!status.url && payload.url) status = { ...status, code: payload.code, url: payload.url };
        if (!status.created_at) status = { ...status, created_at: mintedAt };
        url = resolveInviteUrl(origin, status);
        publish();
        await copy();
        continue;
      }
      if (action === "revoke") {
        const ok = await confirm({
          title: "Revoke invite link?",
          body: "The link stops working immediately. Existing members stay in the team.",
          okLabel: "Revoke link",
          tone: "danger",
        });
        if (!ok) continue;
        try {
          await api(path, { method: "DELETE" });
          setStatus("Invite link revoked");
          status = { exists: false };
          url = null;
          publish();
        } catch (error) {
          setStatusError(error.message);
        }
        continue;
      }
      break;
    }
  } finally {
    ui.close();
  }
  return status;
}

export function createInviteDialogUi({ onInviteStatus = () => {} } = {}) {
  const dialog = modalDialog("invite-modal", { "aria-label": "Team invite link" });
  let pending = null;
  let close = null;
  const resolveWith = (value) => {
    const fn = pending;
    pending = null;
    fn?.(value);
  };
  return {
    status(status) {
      onInviteStatus(status);
    },
    render(model) {
      dialog.innerHTML = inviteDialogBodyHtml(model);
      dialog.querySelectorAll("[data-action]").forEach((btn) => {
        btn.addEventListener("click", () => resolveWith(btn.dataset.action));
      });
      const primary = dialog.querySelector(".modal-footer .btn.primary");
      if (!close) {
        close = openModal(dialog, { initialFocus: primary, onDismiss: () => resolveWith(null) });
      } else {
        primary?.focus();
      }
    },
    nextAction() {
      return new Promise((resolve) => {
        pending = resolve;
      });
    },
    selectUrl() {
      const input = dialog.querySelector("[data-invite-url]");
      input?.focus();
      input?.select?.();
    },
    close() {
      close?.();
    },
  };
}
