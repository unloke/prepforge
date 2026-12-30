import { teamKey } from "../account-keys.js";
import { html } from "../html.js";
import { toolFace } from "../glyph.js";
import { appState, teamsState } from "../core/state.js";
import { api, currentOwnerId, postJson, setStatus, setStatusError } from "../core/api.js";
import { showConfirmModal, showInputModal } from "../core/modals.js";
import { paintShape } from "../shape.js";
import { memberPlaces, TEAM_PANELS } from "./team-regions.js";
import { enterRows } from "../list-enter.js";
import { createInviteDialogUi, paintTeamInviteFooter, runInviteDialog } from "./team-invite.js";
import { GRANT_ROLES, canCopy, roleAllows, roleLabel } from "../share-roles.js";
import { loadTeamDirectory } from "../team-directory.js";
import { clearTeamDetail } from "./teams-loading.js";
import { isAuthError, savePendingAction } from "../auth-gate.js";
import { repertoireLimitMessage } from "../repertoire-limit.js";

// Teams: the caller's teams, one team's members and roles, team share links,
// and the repertoires shared to the caller. Lazy-loaded with the Teams view;
// the functions stay at module level and createTeamsController binds the
// shell's state and helpers they share, once.

let editRepertoire, refreshDashboardRepertoires, requireAccount;

export function createTeamsController(deps) {
  ({ editRepertoire, refreshDashboardRepertoires, requireAccount } = deps);

const TEAM_ROLE_LABELS = { owner: "Owner", admin: "Admin", member: "Member" };
const teamRoleLabel = (role) => TEAM_ROLE_LABELS[role] || role;
const teamById = (teamId) => teamsState.teams.find((tm) => tm.id === teamId) || null;

let teamsModule = null;
let teamsView = null;

function preloadTeamsView() {
  if (!teamsModule) {
    teamsModule = import("./teams.js").catch((err) => { teamsModule = null; throw err; });
  }
  return teamsModule;
}

async function ensureTeamsView() {
  const mod = await preloadTeamsView();
  if (!teamsView) {
    teamsView = mod.createTeamsView({
      appState, teamsState, api, hideTeamDetail, openTeamDetail, loadSharedRepertoires, editRepertoire,
      unshareRepertoireFromTeam, changeTeamShareRole, copySharedRepertoire, teamRoleLabel,
      postJson, setStatus, setStatusError, showConfirmModal, requireAccount,
    });
  }
  return teamsView;
}

async function loadTeams() {
  return (await ensureTeamsView()).loadTeams();
}

function renderTeamsList() {
  if (teamsView) return teamsView.renderTeamsList();
  void ensureTeamsView().then((view) => view.renderTeamsList()).catch(() => {});
}

// The invite line under the team tabs: what the team has NOW (no status means
// no line — never an implied link). Fed by openTeamDetail, and by teamInvite
// after the dialog, whose final status is the truth for that card.
function renderTeamInviteFooter(status) {
  const teamId = teamsState.selectedTeamId;
  paintTeamInviteFooter(document.getElementById("team-invite-foot"), status, {
    origin: globalThis.window?.location?.origin || "",
    copyText: (text) => navigator.clipboard.writeText(text),
    setStatus,
    onManage: teamId ? () => void teamInvite(teamId) : null,
  });
}

function hideTeamDetail() {
  clearTeamDetail(renderTeamsList);
}

let teamDetailSeq = 0;
async function openTeamDetail(teamId) {
  const seq = ++teamDetailSeq;
  const owner = currentOwnerId();
  const generation = appState.ownerGeneration;
  const isCurrent = () => seq === teamDetailSeq && teamsState.selectedTeamId === teamId && owner === currentOwnerId() && generation === appState.ownerGeneration;
  teamsState.selectedTeamId = teamId;
  renderTeamsList(); // reflect the selected row
  const known = teamsState.teams?.find((team) => team.id === teamId);
  const canManageKnown = known?.role === "owner" || known?.role === "admin";
  for (const id of ["team-add-member", "team-detail-invite", "team-share-rep", "team-detail-rename", "team-detail-delete"]) {
    const button = document.getElementById(id);
    if (button) {
      button.hidden = id === "team-detail-delete" ? known?.role !== "owner" : id !== "team-share-rep" && !canManageKnown;
      button.disabled = true;
      button.onclick = null;
    }
  }
  syncTeamActions();
  const name = document.getElementById("team-detail-name");
  if (name) name.textContent = known?.name || "Team";
  const shares = document.getElementById("team-shared-repertoires");
  teamsView?.renderTeamTabCounts({ members: known?.member_count || 0, repertoires: 0 });
  renderTeamInviteFooter(null);
  const card = document.getElementById("team-detail-card");
  const membersEl = document.getElementById("team-members");
  if (!card || !membersEl) return;
  card.inert = false;
  card.hidden = false;
  card.setAttribute?.("aria-busy", "true");
  if (!paintShape("teams", TEAM_PANELS)) {
    membersEl.innerHTML = memberPlaces(known?.member_count);
    if (shares) shares.innerHTML = "";
  }
  let detail;
  try {
    detail = await api(`/api/teams/${encodeURIComponent(teamId)}`);
  } catch (error) {
    if (!isCurrent()) return;
    card.setAttribute?.("aria-busy", "false");
    for (const panel of [membersEl, shares]) {
      if (!panel) continue;
      panel.innerHTML = html`<div class="empty-state" role="alert">${error.message} <button type="button" class="btn sm" data-reload>Retry</button></div>`;
      panel.querySelector?.("button")?.addEventListener("click", () => openTeamDetail(teamId));
    }
    return;
  }
  if (!isCurrent()) return;
  card.setAttribute?.("aria-busy", "false");
  for (const id of ["team-add-member", "team-detail-invite", "team-share-rep", "team-detail-rename", "team-detail-delete"]) {
    const button = document.getElementById(id);
    if (button) button.disabled = false;
  }
  const myRole = detail.role;
  if (known && known.role !== myRole) {
    known.role = myRole;
    renderTeamsList();
  }
  const canManage = myRole === "owner" || myRole === "admin";
  document.getElementById("team-detail-name").textContent = detail.name;
  const addBtn = document.getElementById("team-add-member");
  if (addBtn) { addBtn.hidden = !canManage; addBtn.onclick = () => addTeamMember(teamId); }
  const inviteBtn = document.getElementById("team-detail-invite");
  if (inviteBtn) { inviteBtn.hidden = !canManage; inviteBtn.onclick = () => teamInvite(teamId); }
  const shareBtn = document.getElementById("team-share-rep");
  if (shareBtn) { shareBtn.hidden = false; shareBtn.onclick = () => shareRepertoireIntoTeam(teamId); }
  const renameBtn = document.getElementById("team-detail-rename");
  if (renameBtn) { renameBtn.hidden = !canManage; renameBtn.onclick = () => renameTeam(teamId, detail.name); }
  const deleteBtn = document.getElementById("team-detail-delete");
  if (deleteBtn) { deleteBtn.hidden = myRole !== "owner"; deleteBtn.onclick = () => deleteTeam(teamId, detail.name); }
  const members = detail.members || [];
  // Tab counts from the real payload (prototype puts them on the tabs) + the
  // manager-only invite footer, both before the member rows render.
  if (teamsView) {
    teamsView.renderTeamTabCounts({ members: members.length });
    renderTeamInviteFooter(detail.invite);
  }
  membersEl.innerHTML = html`${members.map((m) => {
    const name = m.display_name;
    const sub = m.lichess_username ? html`<span class="sub">${m.lichess_username}</span>` : "";
    const initial = Array.from(name)[0].toUpperCase();
    const isMe = m.user_id === appState.accountUserId;
    const isOwner = m.role === "owner";
    const uid = m.user_id;
    // Owner row is fixed. Managers get an inline role control on every other row
    // (incl. their own, so an admin can step down; the owner can hand the team over)
    // plus remove; a plain member only
    // sees a read-only badge and a Leave button on their own row. The server
    // enforces all of this too.
    let tail;
    if (isOwner) {
      tail = html`<span class="team-role-badge r-owner">${teamRoleLabel("owner")}</span>`;
    } else if (canManage) {
      const roles = myRole === "owner" ? ["member", "admin", "owner"] : ["member", "admin"];
      const opts = roles.map((r) => html`<option value="${r}"${m.role === r ? " selected" : ""}>${teamRoleLabel(r)}</option>`);
      const removeBtn = html`<button type="button" class="btn icon team-remove" data-user-id="${uid}" data-user-name="${name}" data-self="${isMe ? "1" : "0"}"${isMe ? "" : html` title="Remove member" aria-label="Remove ${name}"`}>${isMe ? "Leave" : "×"}</button>`;
      tail = html`<select class="team-role-select" data-user-id="${uid}" data-user-name="${name}" aria-label="Role for ${name}">${opts}</select>${removeBtn}`;
    } else {
      const leaveBtn = isMe ? html`<button type="button" class="btn icon team-remove" data-user-id="${uid}" data-user-name="${name}" data-self="1">Leave</button>` : "";
      tail = html`<span class="team-role-badge r-${m.role}">${teamRoleLabel(m.role)}</span>${leaveBtn}`;
    }
    return html`<div class="mem-row team-member-row"><span class="avatar sm" aria-hidden="true">${initial}</span><span class="mem-id"><span class="name">${name}${isMe ? html` <span class="sub">(you)</span>` : ""}</span>${sub}</span><span class="team-member-tail">${tail}</span></div>`;
  })}`;
  membersEl.querySelectorAll(".team-role-select").forEach((sel) => {
    sel.addEventListener("change", () => updateMemberRole(teamId, sel.dataset.userId, sel.value, sel.dataset.userName));
  });
  membersEl.querySelectorAll(".team-remove").forEach((btn) => {
    btn.addEventListener("click", () => removeTeamMember(teamId, btn.dataset.userId, btn.dataset.userName, btn.dataset.self === "1", !!detail.invite?.exists));
  });
  renderTeamSharedRepertoires(teamId, detail.shared_repertoires || []);
  syncTeamActions();
}

// The phone's team sheet (index.html #team-actions) offers only the actions
// this role has: each row mirrors a desktop control, and shows while that
// control exists and is not hidden. With nothing to offer, ⋯ goes too.
function syncTeamActions() {
  let any = false;
  document.querySelectorAll("#team-actions [data-mirror]").forEach((row) => {
    const target = document.querySelector(row.dataset.mirror);
    row.hidden = !target || target.hidden;
    any ||= !row.hidden;
  });
  const more = document.getElementById("team-detail-more");
  if (more) more.hidden = !any;
}

// The last repertoires seen shared with each team, so "Share a repertoire"
// offers only the ones not there yet.
const teamSharedById = new Map();

function renderTeamSharedRepertoires(teamId, sharedReps) {
  teamSharedById.set(teamId, sharedReps);
  if (teamsView) return teamsView.renderTeamSharedRepertoires(teamId, sharedReps);
  void ensureTeamsView()
    .then((view) => view.renderTeamSharedRepertoires(teamId, sharedReps))
    .catch(() => {});
}

// The owner changes what the team may do with one of their repertoires. The
// row already shows the new role (the select); a failure puts the old one back.
// Writes to one share run in order, so the last choice is the one that stays.
const roleWrites = new Map();
async function changeTeamShareRole(teamId, repertoireId, role) {
  const key = `${teamId}:${repertoireId}`;
  const list = teamSharedById.get(teamId) || [];
  const item = list.find((r) => r.id === repertoireId);
  if (!item || item.role === role) return;
  const before = item.role;
  item.role = role;
  const write = (roleWrites.get(key) || Promise.resolve()).then(async () => {
    try {
      await postJson("/api/repertoires/access", { repertoire_id: repertoireId, team_id: teamId, role });
      setStatus(`Team role for "${item.name}": ${roleLabel(role)}`);
    } catch (error) {
      if (item.role === role) item.role = before;
      setStatusError(error.message);
      if (teamsState.selectedTeamId === teamId) renderTeamSharedRepertoires(teamId, list);
    }
  });
  roleWrites.set(key, write);
  await write;
  if (roleWrites.get(key) === write) roleWrites.delete(key);
}

async function unshareRepertoireFromTeam(teamId, repertoireId, name) {
  const confirmed = await showConfirmModal({
    title: `Stop sharing "${name}"?`,
    body: "Team members lose access to it.",
    okLabel: "Unshare",
    cancelLabel: "Cancel",
    tone: "danger",
  });
  if (!confirmed) return;
  try {
    await api(`/api/teams/${encodeURIComponent(teamId)}/repertoires/${encodeURIComponent(repertoireId)}`, { method: "DELETE" });
    setStatus(`Stopped sharing "${name}" with the team`);
    await refreshDashboardRepertoires();
    await openTeamDetail(teamId);
  } catch (error) {
    setStatusError(error.message);
  }
}

let createTeamDraft = "";
let activeCreateTeamDialog = null;

function readCreateTeamDraft() {
  if (createTeamDraft) return createTeamDraft;
  try { return typeof sessionStorage !== "undefined" ? sessionStorage.getItem(teamKey(currentOwnerId())) || "" : ""; } catch { return ""; }
}

function saveCreateTeamDraft(value) {
  createTeamDraft = String(value || "");
  try {
    if (typeof sessionStorage !== "undefined") {
      if (createTeamDraft) sessionStorage.setItem(teamKey(currentOwnerId()), createTeamDraft);
      else sessionStorage.removeItem(teamKey(currentOwnerId()));
    }
  } catch { /* storage unavailable */ }
}

async function createTeam() {
  if (!requireAccount("Sign in to create a team", "new-team")) return;
  if (activeCreateTeamDialog) return activeCreateTeamDialog;
  let failedWithAuth = false;
  const run = showInputModal({
    title: "New team",
    okLabel: "Create",
    fields: [{ name: "name", label: "Team name", default: readCreateTeamDraft() }],
    onInput: (values) => { failedWithAuth = false; saveCreateTeamDraft(values.name || ""); },
    // The dialog holds its pending state while the request runs, so the click
    // reads as work in progress instead of a dropped click.
    onSubmit: async (result, close) => {
      const name = (result.name || "").trim();
      if (!name) throw new Error("Enter a team name.");
      saveCreateTeamDraft(name);
      try {
        const team = await postJson("/api/teams", { name });
        saveCreateTeamDraft("");
        teamsState.teams = [team, ...(teamsState.teams || []).filter((t) => t.id !== team.id)];
        teamsState.selectedTeamId = team.id;
        teamsView?.selectTeamPane?.("members");
        setStatus(`Created team "${name}"`, { severity: "success" });
        await loadTeams();
        close(team);
        return team;
      } catch (error) {
        failedWithAuth = isAuthError(error);
        setStatusError(error.message);
        if (failedWithAuth) savePendingAction("new-team", { route: "#/teams" });
        return null;
      }
    },
  }).finally(() => { if (activeCreateTeamDialog === run) activeCreateTeamDialog = null; });
  activeCreateTeamDialog = run;
  const created = await run;
  if (!created && !failedWithAuth) saveCreateTeamDraft("");
  return created || null;
}

async function renameTeam(teamId, currentName) {
  await showInputModal({
    title: "Rename team",
    okLabel: "Save",
    fields: [{ name: "name", label: "Team name", default: currentName }],
    onSubmit: async (result, close) => {
      const name = (result.name || "").trim();
      if (!name) { setStatus("Name is empty"); return; }
      try {
        const updated = await api(`/api/teams/${encodeURIComponent(teamId)}`, { method: "PATCH", body: JSON.stringify({ name }) });
        const existing = teamsState.teams?.find((team) => team.id === teamId);
        if (existing) existing.name = updated?.name || name;
        setStatus(`Renamed to "${name}"`);
        await loadTeams();
        close(result);
      } catch (error) {
        setStatusError(error.message);
      }
    },
  });
}

async function deleteTeam(teamId, name) {
  const confirmed = await showConfirmModal({
    title: "Delete team?",
    body: `"${name}" will be removed. Members lose access to its repertoires.`,
    okLabel: "Delete", cancelLabel: "Cancel", tone: "danger",
  });
  if (!confirmed) return;
  try {
    await api(`/api/teams/${encodeURIComponent(teamId)}`, { method: "DELETE" });
    hideTeamDetail();
    setStatus(`Deleted team "${name}"`);
    await loadTeams();
    await refreshDashboardRepertoires();
  } catch (error) {
    setStatusError(error.message);
  }
}

async function addTeamMember(teamId) {
  let failedHandle = null, openInvite = false, modalOverlay = null;
  await showInputModal({
    title: "Add member",
    okLabel: "Add",
    fields: [
      { name: "lichess_username", label: "Their Lichess username", default: "", hint: "They need a PrepForge account with Lichess linked." },
      { name: "role", label: "Role", type: "select", default: "member", options: [{ value: "member", label: "Member" }, { value: "admin", label: "Admin (can manage members)" }] },
    ],
    onInput: (values, overlay) => {
      modalOverlay = overlay;
      const handle = (values.lichess_username || "").trim().toLowerCase();
      const okBtn = overlay?.querySelector?.('[data-action="ok"]');
      if (okBtn) okBtn.disabled = failedHandle !== null && handle === failedHandle;
      const errorEl = overlay?.querySelector?.("[data-form-error]");
      if (errorEl && failedHandle !== null && handle !== failedHandle) { errorEl.hidden = true; errorEl.textContent = ""; }
    },
    onSubmit: async (result, close) => {
      const handle = (result.lichess_username || "").trim();
      if (!handle) throw new Error("Enter a Lichess username.");
      if (failedHandle !== null && handle.toLowerCase() === failedHandle) return;
      try {
        await postJson(`/api/teams/${encodeURIComponent(teamId)}/members`, { lichess_username: handle, role: result.role || "member" });
      } catch (error) {
        failedHandle = handle.toLowerCase();
        Promise.resolve().then(() => Promise.resolve()).then(() => {
          const dialog = modalOverlay || (typeof document !== "undefined" ? document.querySelector?.("dialog.modal[open]") : null);
          const okBtn = dialog?.querySelector?.('[data-action="ok"]');
          if (okBtn) okBtn.disabled = true;
          const errorEl = dialog?.querySelector?.("[data-form-error]");
          if (errorEl && /invite link/i.test(String(error?.message || "")) && typeof document !== "undefined" && document.createElement) {
            const inviteBtn = document.createElement("button");
            Object.assign(inviteBtn, { type: "button", className: "btn sm", textContent: "Invite link…" });
            inviteBtn.dataset.action = "invite-link";
            inviteBtn.addEventListener("click", () => { openInvite = true; close(null); });
            errorEl.append?.(" ", inviteBtn);
          }
        });
        throw error;
      }
      close(result);
      setStatus(`Added ${handle}`);
      await loadTeams();
    },
  });
  if (openInvite) await teamInvite(teamId);
}

async function updateMemberRole(teamId, userId, role, name) {
  try {
    if (role === "owner" && !await showConfirmModal({
      title: `Make ${name} the owner?`,
      body: "You become an admin. Only the new owner can undo this.",
      okLabel: "Hand over", cancelLabel: "Cancel", tone: "danger",
    })) return await openTeamDetail(teamId);
    await api(
      `/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}`,
      { method: "PATCH", body: JSON.stringify({ role }) }
    );
    setStatus({ owner: `${name} owns the team now`, admin: "Promoted to admin", member: "Set to member" }[role]);
  } catch (error) {
    setStatusError(error.message);
  }
  // Re-render either way: on success to reflect any rights change, on failure to
  // revert the <select> back to the server's truth.
  await openTeamDetail(teamId);
}

async function removeTeamMember(teamId, userId, label, isSelf, hasInvite) {
  const confirmed = await showConfirmModal({
    title: isSelf ? "Leave team?" : "Remove member?",
    body: isSelf
      ? "You lose access to its repertoires, and it loses access to yours."
      : `${label} loses access to its repertoires, and the team to theirs.${hasInvite ? " The invite link changes." : ""}`,
    okLabel: isSelf ? "Leave" : "Remove",
    cancelLabel: "Cancel",
    tone: "danger",
  });
  if (!confirmed) return;
  try {
    await api(
      `/api/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}`,
      { method: "DELETE" }
    );
    setStatus(isSelf ? "Left team" : `Removed ${label}`);
    if (isSelf) {
      hideTeamDetail();
      teamsView?.selectTeamPane?.("members");
      await refreshDashboardRepertoires();
    }
    await loadTeams();
  } catch (error) {
    setStatusError(error.message);
  }
}

// The team's shareable join link. Opening the dialog reads the link's status and
// never rotates it; minting a new code is an explicit, confirmed action inside
// the dialog (views/team-invite.js).
async function teamInvite(teamId) {
  // The dialog stays open across actions. Its own openTeamDetail re-read is a
  // snapshot from opening time and paints AFTER the dialog closes, so the line
  // is repainted from the dialog's last known status after that read, not before.
  let status = null;
  const ui = createInviteDialogUi({
    onInviteStatus: (next) => { status = next; renderTeamInviteFooter(next); },
  });
  try {
    status = await runInviteDialog(teamId, {
      api,
      postJson,
      origin: window.location.origin,
      copyText: (text) => navigator.clipboard.writeText(text),
      confirm: showConfirmModal,
      setStatus,
      setStatusError,
      ui,
    });
  } catch (error) {
    setStatusError(error.message);
  }
  await openTeamDetail(teamId);
  renderTeamInviteFooter(status);
}

// In-team "add a repertoire": share one of the caller's OWN repertoires with this
// team at a role every member gets. The repertoire's Share dialog changes it later.
async function shareRepertoireIntoTeam(teamId) {
  let reps = [];
  try {
    const payload = await api("/api/repertoires");
    reps = payload.repertoires || [];
  } catch (error) {
    setStatusError(error.message);
    return;
  }
  const already = new Set((teamSharedById.get(teamId) || []).map((r) => r.id));
  const candidates = reps.filter((r) => !already.has(r.id));
  if (!candidates.length) {
    setStatus(
      reps.length ? "All your repertoires are shared here" : "You have no repertoires to share"
    );
    return;
  }
  const result = await showInputModal({
    title: "Share a repertoire",
    okLabel: "Share",
    fields: [
      {
        name: "repertoire",
        label: "Repertoire",
        type: "select",
        default: candidates[0].id,
        options: candidates.map((r) => ({ value: r.id, label: r.name })),
      },
      {
        name: "role",
        label: "Team members",
        type: "select",
        default: "view",
        options: GRANT_ROLES.map((r) => ({ value: r, label: roleLabel(r) })),
      },
    ],
  });
  if (!result || !result.repertoire) return;
  try {
    await postJson("/api/repertoires/access", {
      repertoire_id: result.repertoire,
      team_id: teamId,
      role: result.role || "view",
    });
    setStatus("Shared with the team");
    await refreshDashboardRepertoires();
    await openTeamDetail(teamId);
  } catch (error) {
    setStatusError(error.message);
  }
}

// Copy a team-shared repertoire the caller doesn't own into their own account.
async function copySharedRepertoire(repertoireId) {
  const full = repertoireLimitMessage();
  if (full) {
    setStatusError(full);
    return;
  }
  try {
    const result = await postJson("/api/repertoires/fork", { repertoire_id: repertoireId });
    setStatus(`Copied "${result.name}" to your repertoires`);
    await refreshDashboardRepertoires();
  } catch (error) {
    setStatusError(error.message);
  }
}

let sharedRepertoiresSeq = 0;
async function loadSharedRepertoires() {
  const seq = ++sharedRepertoiresSeq;
  const owner = currentOwnerId();
  const generation = appState.ownerGeneration;
  const isCurrent = () => seq === sharedRepertoiresSeq && owner === currentOwnerId() && generation === appState.ownerGeneration;
  const container = document.getElementById("teams-shared");
  if (!container) return;
  // The card is there once something is shared, or once the read fails.
  const card = container.closest?.(".card");
  try {
    const [payload] = await Promise.all([api("/api/repertoires"), loadTeamDirectory(appState, teamsState, api)]);
    if (!isCurrent()) return;
    const shared = payload.shared || [];
    if (card) card.hidden = !shared.length;
    container.innerHTML = html`${shared
      .map((item) => {
        const id = item.id;
        const name = item.name;
        const color = item.color || "white";
        const team = item.team_id ? teamById(item.team_id) : null;
        const via = item.team_id ? `via ${team ? team.name : "a team"}` : item.owner_display_name || "";
        return html`
          <div class="mem-row shared-rep-row" data-repertoire-id="${id}">
            <span class="color-dot ${color}"></span>
            <span class="mem-id" role="button" tabindex="0">
              <span class="name">${name}</span>
              ${via ? html`<span class="sub"><span class="sub-role">${roleLabel(item.role)} · </span>${via}</span>` : ""}
            </span>
            <span class="team-member-tail">
              <span class="team-role-badge share-role-badge" title="${roleAllows(item.role)}">${roleLabel(item.role)}</span>
              ${canCopy(item.role) ? html`<button type="button" class="btn tool team-copy" data-rep-id="${id}">${toolFace("copy", "Copy to Library")}</button>` : ""}
            </span>
          </div>`;
      })}`;
    enterRows(container, { key: (row) => row.dataset.repertoireId });
    container.querySelectorAll(".shared-rep-row").forEach((row) => {
      const open = () => openSharedRepertoire(row.dataset.repertoireId);
      row.addEventListener("click", (event) => {
        if (event.target.closest(".team-copy")) return;
        open();
      });
      row.querySelector(".mem-id")?.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          open();
        }
      });
    });
    container.querySelectorAll(".team-copy").forEach((btn) => {
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        copySharedRepertoire(btn.dataset.repId);
      });
    });
  } catch (error) {
    if (!isCurrent()) return;
    if (card) card.hidden = !!document.querySelector?.('#teams-list [role="alert"]');
    container.innerHTML = html`<div class="empty-state" role="alert">${error.message} <button type="button" class="btn sm" data-reload>Retry</button></div>`;
    container.querySelector?.("button")?.addEventListener("click", loadSharedRepertoires);
  }
}

async function openSharedRepertoire(repertoireId) {
  await editRepertoire(repertoireId);
}

  return {
    invalidateRequests: () => { teamDetailSeq++; sharedRepertoiresSeq++; },
    teamRoleLabel,
    teamById,
    preloadTeamsView,
    ensureTeamsView,
    loadTeams,
    renderTeamsList,
    renderTeamInviteFooter,
    hideTeamDetail,
    openTeamDetail,
    syncTeamActions,
    renderTeamSharedRepertoires,
    unshareRepertoireFromTeam,
    changeTeamShareRole,
    createTeam,
    renameTeam,
    deleteTeam,
    addTeamMember,
    updateMemberRole,
    removeTeamMember,
    teamInvite,
    shareRepertoireIntoTeam,
    copySharedRepertoire,
    loadSharedRepertoires,
    openSharedRepertoire,
  };
}
