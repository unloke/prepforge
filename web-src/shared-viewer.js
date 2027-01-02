import { appState, buildState, teamsState } from "./core/state.js";
import { api, postJson, setStatus, setStatusError } from "./core/api.js";
import { showConfirmModal } from "./core/modals.js";
import { countOf } from "./plural.js";
import { repertoireLimitMessage } from "./repertoire-limit.js";
import { buildRole, canCopy, roleLabel } from "./share-roles.js";
import { buildNodeAt } from "./build-path.js";
import { parseWorkspaceLocation } from "./workspace-url.js";

// The shared-repertoire viewer (?shared=<token>): a guest-readable, mutation-free
// Build view of someone else's repertoire, the role banner every shared state
// uses, "Copy to my account", share links and team joins.

let ensureSession, requireAccount, editRepertoire, refreshDashboardRepertoires, switchView, loadTeams, showBuildError,
  hydrateBuild, removeReadOnlyBanner, syncCoverageReadOnlyState, syncViewHeads;

export function createSharedViewer(deps) {
  ({ ensureSession, requireAccount, editRepertoire, refreshDashboardRepertoires, switchView, loadTeams, showBuildError,
    hydrateBuild, removeReadOnlyBanner, syncCoverageReadOnlyState, syncViewHeads } = deps);
  return { maybeOpenSharedView, maybeHandleJoinLink, renderReadOnlyBanner, forkReadableRepertoire };
}

// A share URL (/?shared=<token>) opens the Build view as a guest-readable,
// mutation-free viewer of someone else's repertoire. "Copy to my account" forks
// it server-side; signing in reloads the page with the token still in the URL,
// so the viewer (and the Copy button) come right back.

export async function maybeOpenSharedView() {
  let token = null;
  try {
    token = new URLSearchParams(window.location.search).get("shared");
  } catch (_) {
    return false;
  }
  if (!token) return false;
  try {
    const payload = await api(`/api/shared/${encodeURIComponent(token)}`);
    appState.sharedToken = token;
    buildState.deadLink = false;
    const { node } = parseWorkspaceLocation(window.location.href);
    await hydrateBuild(payload, buildNodeAt(payload.nodes, node) || payload.selected_node_id);
    renderReadOnlyBanner(payload);
    switchView("build");
    syncCoverageReadOnlyState();
    return true;
  } catch (error) {
    // The page the link leads to says so, in place of whatever page is behind it.
    const gone = error.status === 404;
    if (gone) clearParam("shared");
    buildState.deadLink = true;
    switchView("build", { blank: true });
    showBuildError(gone ? null : maybeOpenSharedView, { text: "This link was turned off. Ask for a new one." });
    return false;
  }
}

// A join URL (/?join=<code>) redeems a team invite. Mirrors the shared viewer:
// signed-out visitors are nudged to sign in (the ?join= survives the reload), then
// we preview the team and let them confirm before joining. Idempotent server-side.
export async function maybeHandleJoinLink() {
  let code = null;
  try {
    code = new URLSearchParams(window.location.search).get("join");
  } catch (_) {
    return false;
  }
  if (!code) return false;
  // ?join= stays in the URL; we resume after the sign-in reload.
  if (!requireAccount("Sign in to join the team")) return false;
  let preview;
  try {
    preview = await api(`/api/teams/join/${encodeURIComponent(code)}`);
  } catch (error) {
    setStatus(`Invite link problem: ${error.message}`, { severity: "error" });
    clearParam("join");
    return false;
  }
  // A member who follows the link again wants the team, not a question.
  const confirmed = preview.already_member || await showConfirmModal({
    title: `Join ${preview.name}?`,
    body: countOf(preview.member_count, "member"),
    okLabel: "Join",
  });
  clearParam("join");
  if (!confirmed) return false;
  let result;
  try {
    result = await postJson(`/api/teams/join/${encodeURIComponent(code)}`, {});
  } catch (error) {
    setStatus(`Couldn't join: ${error.message}`, { severity: "error" });
    return false;
  }
  const team = result.team;
  setStatus(result.joined ? `Joined ${team.name}` : `You're already in ${team.name}`);
  teamsState.selectedTeamId = team.id;
  switchView("teams");
  await loadTeams();
  return true;
}

function clearParam(name) {
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete(name);
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  } catch (_) {
    /* cosmetic */
  }
}

// The shared/read-only banner is a static host in the Opus panel (index.html).
// Both states only change its text and visibility — no element is created,
// prepended, or re-rendered here, so the shared state renders in exactly the
// same panel composition as the writable one.
// The banner names the caller's role; Copy shows only where the owner allows it.
export function renderReadOnlyBanner(payload) {
  const banner = document.getElementById("shared-banner");
  if (!banner) return;
  const role = buildRole(payload);
  const title = document.getElementById("shared-banner-title");
  if (title) title.textContent = `${roleLabel(role)} · ${payload.name} · shared with you`;
  const fork = document.getElementById("shared-fork-btn");
  if (fork) fork.hidden = !canCopy(role);
  // Anyone it is shared with drills it on their own progress; a public link is
  // not a share, so its viewers copy it first.
  const train = document.getElementById("shared-train-btn");
  if (train) train.hidden = !!appState.sharedToken;
  banner.dataset.role = role;
  banner.hidden = false;
  syncViewHeads();
}


let copying = false;
export async function forkReadableRepertoire() {
  if (copying) return;
  const button = document.getElementById("shared-fork-btn");
  copying = true;
  if (button) button.disabled = true;
  try {
    await copyOpenRepertoire();
  } finally {
    copying = false;
    if (button) button.disabled = false;
  }
}

async function copyOpenRepertoire() {
  const viaToken = !!appState.sharedToken;
  const viaGrant = !!buildState.build && buildRole(buildState.build) !== "owner";
  if ((!viaToken && !viaGrant) || !canCopy(buildRole(buildState.build))) return;
  if (!(await ensureSession())) return;
  const full = repertoireLimitMessage();
  if (full) {
    setStatusError(full);
    return;
  }
  try {
    const result = viaToken
      ? await postJson(
          `/api/shared/${encodeURIComponent(appState.sharedToken)}/fork`,
          {},
        )
      : await postJson("/api/repertoires/fork", {
          repertoire_id: buildState.build.repertoire_id,
        });
    appState.sharedToken = null;
    removeReadOnlyBanner();
    if (viaToken) {
      try {
        window.history.replaceState(null, "", window.location.pathname);
      } catch (_) {
        /* cosmetic */
      }
    }
    await editRepertoire(result.repertoire_id);
    await refreshDashboardRepertoires();
    setStatus(`Copied "${result.name}" to your account — it's yours now`);
  } catch (error) {
    setStatusError(error.message);
  }
}
