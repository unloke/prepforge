import { html } from "../html.js";
import { shortDate } from "../dates.js";
import { modalDialog, openModal } from "../core/dialog.js";

// Adding people to a team, in one dialog: the link to send them, or the Lichess name of
// someone who is here already. Opening it reads the link and never changes it.

export function inviteUrl(origin, status) {
  if (!status?.exists || !status.url) return null;
  return status.url.startsWith("http") ? status.url : `${String(origin || "").replace(/\/$/, "")}${status.url}`;
}

export function createTeamInvite(teamId, { api, postJson, origin, copyText, confirm }) {
  const team = `/api/teams/${encodeURIComponent(teamId)}`;
  let status = { exists: false };
  const invite = {
    get url() { return inviteUrl(origin, status); },
    get status() { return status; },
    async load() { status = await api(`${team}/invite`); },
    // True when the link is on the clipboard: a browser may refuse that.
    async copy() {
      if (!invite.url) status = { exists: true, ...await postJson(`${team}/invite`, {}) };
      try {
        await copyText(invite.url);
        return true;
      } catch {
        return false;
      }
    },
    async renew() {
      if (!await confirm({ title: "Make a new link?", body: "The current link stops working.", okLabel: "New link", tone: "danger" })) return false;
      status = { exists: true, ...await postJson(`${team}/invite`, {}) };
      return true;
    },
    async revoke() {
      if (!await confirm({ title: "Turn off the link?", body: "It stops working. Members stay.", okLabel: "Turn off", tone: "danger" })) return false;
      await api(`${team}/invite`, { method: "DELETE" });
      status = { exists: false };
      return true;
    },
    add: (name) => postJson(`${team}/members`, { lichess_username: name, role: "member" }),
  };
  return invite;
}

export function addMembersHtml({ url, status }) {
  const until = shortDate(status?.expires_at);
  return html`<div class="modal-title">Add members<button class="auth-close" data-act="close" type="button" aria-label="Close">×</button></div>
    <div class="modal-body">
      <section class="invite-way"><h3>Send a link</h3>${url
        ? html`<div class="invite-line"><input type="text" value="${url}" data-invite-url aria-label="Invite link" readonly /><button type="button" class="btn primary" data-act="copy">Copy link</button></div><div class="invite-more">${until ? html`<span>Until ${until}</span>` : ""}<button type="button" class="btn sm" data-act="renew">New link</button><button type="button" class="btn sm" data-act="revoke">Turn off</button></div>`
        : html`<button type="button" class="btn primary" data-act="copy">Create link</button>`}</section>
      <form class="invite-way" novalidate><h3>Or add by Lichess username</h3><div class="invite-line"><input type="text" name="username" aria-label="Lichess username" title="Someone with Lichess linked here" autocomplete="off" autocapitalize="none" spellcheck="false" /><button type="submit" class="btn">Add</button></div><p class="auth-error" role="alert" hidden></p></form>
    </div>`;
}

export async function openAddMembers(teamId, { setStatus, setStatusError, onAdded, ...deps }) {
  const invite = createTeamInvite(teamId, deps);
  try {
    await invite.load();
  } catch (error) {
    return void setStatusError(error.message);
  }
  const dialog = modalDialog("invite-modal", { "aria-label": "Add members" });
  const $ = (selector) => dialog.querySelector(selector);
  const paint = () => {
    const typed = $('[name="username"]')?.value || "";
    dialog.innerHTML = addMembersHtml(invite);
    $('[name="username"]').value = typed;
  };
  paint();
  const closed = new Promise((resolve) => {
    const close = openModal(dialog, { initialFocus: $('[data-act="copy"]'), onDismiss: () => { close(); resolve(); } });
    let busy = false;
    const run = async (work) => {
      if (busy) return;
      busy = true;
      try {
        await work();
      } catch (error) {
        setStatusError(error.message);
      } finally {
        busy = false;
      }
    };
    const acts = {
      close: async () => { close(); resolve(); },
      copy: async () => {
        const copied = await invite.copy();
        paint();
        const button = $('[data-act="copy"]');
        if (copied) {
          button.textContent = "Copied";
          setTimeout(() => { button.textContent = "Copy link"; }, 2000);
        } else $("[data-invite-url]")?.select();
        button.focus();
      },
      renew: async () => { if (await invite.renew()) { paint(); setStatus("New invite link"); } $('[data-act="copy"]').focus(); },
      revoke: async () => { if (await invite.revoke()) { paint(); setStatus("Invite link turned off"); } $('[data-act="copy"]').focus(); },
    };
    dialog.addEventListener("click", (event) => {
      const act = event.target.closest("[data-act]")?.dataset.act;
      if (act === "close") void acts.close();
      else if (act) void run(acts[act]);
    });
    dialog.addEventListener("submit", (event) => {
      event.preventDefault();
      const field = $('[name="username"]'), error = $("form .auth-error"), name = field.value.trim().replace(/^@/, "");
      if (!name) return void field.focus();
      void run(async () => {
        error.hidden = true;
        try {
          await invite.add(name);
        } catch (refusal) {
          error.textContent = refusal.status === 404 ? `${name} hasn’t linked Lichess here. Send them the link.` : refusal.message;
          error.hidden = false;
          return void field.select();
        }
        // Said in the box that emptied: a notice sits dimmed behind this dialog.
        field.value = "";
        field.placeholder = `Added ${name}`;
        await onAdded();
        field.focus();
      });
    });
  });
  await closed;
}
