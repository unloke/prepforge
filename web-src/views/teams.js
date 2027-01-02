import "./shared/first-state.css";
import { html } from "../html.js";
import { toolFace } from "../glyph.js";
// Teams tab view (lazy-loaded from app.js). Lists the caller's teams, drills into
// one to manage membership, and surfaces repertoires shared to a team.
// Detail workspace follows the ui-prototype-v2 sheet: Members / Shared
// repertoires as two tabs over ONE panel (counts live on the tabs), with the
// invite-link status as a footer line under the tabs.
import { loadTeamDirectory } from "../team-directory.js";
import { enterOnce, enterRows } from "../list-enter.js";
import { rememberShape } from "../shape.js";
import { TEAM_REGIONS } from "./team-regions.js";
import { PHONE_QUERY } from "../phone-layout.js";
import { positionThumbnail } from "./shared/position-thumbnail.js";
import { parseFenBoard, pieceSvg } from "../board/ui.js";
import { GRANT_ROLES, canCopy, roleAllows, roleLabel } from "../share-roles.js";

const SEARCH_FROM = 6;

export function createTeamsView({
  appState, teamsState,
  api,
  hideTeamDetail,
  openTeamDetail,
  loadSharedRepertoires,
  editRepertoire,
  unshareRepertoireFromTeam,
  changeTeamShareRole,
  copySharedRepertoire,
  teamRoleLabel,
  postJson,
  setStatus = () => {},
  setStatusError = () => {},
  showConfirmModal = async () => false,
  requireAccount = () => false,
}) {
  // Teams are the one place others must be able to find you by name.
  const hasAccount = () => appState.signedIn && !appState.guest;

  function selectTeamPane(pane) {
    document.querySelectorAll("[data-team-pane]").forEach((tab) => {
      const active = tab.dataset.teamPane === pane;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    });
    document.querySelectorAll("[data-team-panel]").forEach((panel) => {
      const off = panel.dataset.teamPanel !== pane, entering = !off && "off" in panel.dataset;
      if (off) panel.dataset.off = ""; else delete panel.dataset.off;
      if (entering) enterOnce(panel);
    });
  }

  function bindTeamTabs() {
    document.querySelectorAll("[data-team-pane]").forEach((tab) => {
      if (tab.dataset.teamTabsBound === "1") return;
      tab.dataset.teamTabsBound = "1";
      tab.addEventListener("click", () => selectTeamPane(tab.dataset.teamPane));
      tab.addEventListener("keydown", (event) => {
        if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
        event.preventDefault();
        const next = tab.dataset.teamPane === "members" ? "repertoires" : "members";
        selectTeamPane(next);
        document.querySelector(`[data-team-pane="${next}"]`)?.focus();
      });
    });
  }

  // Real counts on the tabs (prototype "Members 3 / Shared repertoires 2"),
  // hidden while there is nothing to count. Renderers patch one dimension each
  // (detail members / shared repertoires); the other keeps its last real value.
  const tabCounts = { members: 0, repertoires: 0 };
  function renderTeamTabCounts(patch = {}) {
    Object.assign(tabCounts, patch);
    document.querySelectorAll("[data-team-count]").forEach((el) => {
      const n = tabCounts[el.dataset.teamCount] || 0;
      el.textContent = String(n);
      el.hidden = !(n > 0);
    });
  }

  function teamMemberCountLabel(count) {
    const n = Number(count) || 0;
    return `${n} member${n === 1 ? "" : "s"}`;
  }

  let loadSeq = 0;
  async function loadTeams() {
    const seq = ++loadSeq;
    const owner = appState.accountUserId;
    const generation = appState.ownerGeneration;
    const isCurrent = () => seq === loadSeq && owner === appState.accountUserId && generation === appState.ownerGeneration;
    const list = document.getElementById("teams-list");
    const shared = document.getElementById("teams-shared");
    if (!list) return;
    list.setAttribute("aria-busy", "true");
    const newButton = document.getElementById("teams-new");
    if (newButton) newButton.disabled = false;
    const newMirror = document.querySelector('[data-mirror="#teams-new"]');
    if (newMirror) newMirror.disabled = false;
    const emptyCard = document.querySelector?.("#view-teams .team-empty");
    if (emptyCard) emptyCard.hidden = true;
    // Before /api/auth/me lands, the session is UNKNOWN, not signed out. Painting
    // guest state here flashed Sign up for a signed-in user on reload,
    // so hold a neutral loading state until auth is
    // known instead — including the owner-scoped affordances.
    if (!appState.authKnown) {
      const newTeam = document.getElementById("teams-new");
      if (newTeam) newTeam.disabled = true;
      return;
    }
    // A guest gets one Sign up action. The list and the shares card
    // have nothing to show yet, so they don't repeat it.
    const sharedCard = shared && shared.closest ? shared.closest(".card") : null;
    if (sharedCard && !hasAccount()) sharedCard.hidden = true;
    if (!hasAccount()) {
      list.setAttribute("aria-busy", "false");
      list.innerHTML = "";
      if (shared) shared.innerHTML = "";
      renderTeamEmptyCard("signed-out");
      hideTeamDetail();
      return;
    }
    const search = document.getElementById("teams-search");
    const searchField = search?.closest?.(".search-field");
        if (search) search.disabled = true;
    const newTeam = document.getElementById("teams-new");
    if (newTeam) newTeam.hidden = false;
    try {
      const before = teamsState.teams || [];
      const directory = loadTeamDirectory(appState, teamsState, api, { refresh: true });
      loadSharedRepertoires();
      const teams = await directory;
      if (!isCurrent() || teams === null) return;
      const gone = before.find((team) => !teams.some(({ id }) => id === team.id));
      if (gone) setStatus(`You're no longer in ${gone.name}`);
      renderTeamsList();
      // The team the user picked reopens (a reload, or a member add/remove).
      // Beside the directory the detail pane would otherwise be a blank card, so
      // the first team opens; a phone shows the list first.
      const picked = teamsState.teams.some((team) => team.id === teamsState.selectedTeamId)
        ? teamsState.selectedTeamId
        : !globalThis.matchMedia?.(PHONE_QUERY).matches && teamsState.teams[0]?.id;
      if (picked) {
        await openTeamDetail(picked);
      } else {
        hideTeamDetail();
      }
      renderTeamEmptyCard(teamsState.teams.length ? "choose" : "no-teams");
      if (isCurrent()) rememberShape("teams", TEAM_REGIONS);
    } catch (error) {
      if (!isCurrent()) return;
      hideTeamDetail();
      // A failure says what went wrong and how to retry, like the Library's.
      // It reads the shared list again too, so that card does not repeat it.
      const shared = document.querySelector?.("#view-teams .incoming");
      if (shared) shared.hidden = true;
      list.innerHTML = html`<div role="alert" class="empty-state">${error.message} <button class="btn sm" type="button" data-reload>Retry</button></div>`;
      list.querySelector("button")?.addEventListener("click", loadTeams);
    }
    if (isCurrent()) {
      list.setAttribute("aria-busy", "false");
      if (search) search.disabled = false;
    }
  }

  // The placeholder card beside the directory says what to do next for the
  // current state (signed out / no teams yet / none picked) instead of a bare
  // blank. It names the state and the one step that changes it; it does not
  // describe what a team holds.
  function renderTeamEmptyCard(kind) {
    const emptyCard = document.querySelector?.("#view-teams .team-empty");
    if (emptyCard) emptyCard.hidden = false;
    emptyCard?.classList.toggle("study", kind !== "choose");
    const title = document.getElementById("team-empty-title");
    if (title) title.textContent = kind === "choose" ? "No team selected" : "Prepare together";
    if (kind !== "choose" && emptyCard) import("./shared/first-board.js").then((mod) => mod.mountFirstBoard(emptyCard, "teams"));
    // The page composes around the state: with no team yet the empty card is the
    // first-run panel and carries its own New team (teams.css).
    document.querySelector("#view-teams .teams")?.setAttribute("data-empty", kind);
    const create = document.getElementById("team-empty-new");
    if (create) create.hidden = kind !== "no-teams";
    const signIn = document.getElementById("team-empty-signin");
    if (signIn) {
      signIn.hidden = kind !== "signed-out";
      if (!signIn.dataset.bound) {
        signIn.dataset.bound = "true";
        signIn.addEventListener("click", () => requireAccount());
      }
    }
  }


  function renderTeamsList() {
    const list = document.getElementById("teams-list");
    if (!list) return;
    const search = document.getElementById("teams-search");
    if (search && !search.dataset.bound) {
      search.dataset.bound = "true";
      search.addEventListener("input", renderTeamsList);
    }
    bindTeamTabs();
    // A directory that fits in one look needs no search.
    const searchField = search?.closest?.(".search-field");
    if (searchField) searchField.hidden = !hasAccount() || teamsState.teams.length < SEARCH_FROM;
    // A guest already gets the Sign in button in the main card; a second
    // primary "New team" beside it only competes with it.
    const newTeam = document.getElementById("teams-new");
    if (newTeam) newTeam.hidden = !hasAccount();
    // Same rule as loadTeams(): until the session is known the collection is not
    // "empty", it is unread.
    if (!appState.authKnown) return;
    // hideTeamDetail() re-renders the list; keep the guest's sign-in line.
    if (!hasAccount()) {
      list.innerHTML = "";
      return;
    }
    // No teams: the card beside the directory already says "No teams yet" and how
    // to start one, so the directory is just empty.
    if (!teamsState.teams.length) {
      list.innerHTML = "";
      return;
    }
    const query = (searchField?.hidden ? "" : search?.value || "").trim().toLocaleLowerCase();
    const visibleTeams = teamsState.teams.filter((team) => team.name.toLocaleLowerCase().includes(query));
    list.innerHTML = visibleTeams.length ? html`${visibleTeams
      .map((team) => {
        const id = team.id;
        const name = team.name;
        const role = teamRoleLabel(team.role);
        const countLabel = teamMemberCountLabel(team.member_count);
        const selectedCls = teamsState.selectedTeamId === team.id ? " is-selected" : "";
        const roleKey = team.role || "member";
        return html`
        <div class="team-row${selectedCls}" role="button" tabindex="0" data-team-id="${id}" aria-pressed="${teamsState.selectedTeamId === team.id}">
          <span class="tr-text">
            <span class="name">${name}</span>
            <span class="sub">${countLabel}</span>
          </span>
          <span class="team-role-badge r-${roleKey}">${role}</span>
        </div>`;
      })}` : html`<div class="empty-state">No teams match your search.</div>`;
    enterRows(list, { key: (row) => row.dataset.teamId });
    list.querySelectorAll(".team-row").forEach((row) => {
      const open = () => {
        const changed = teamsState.selectedTeamId !== row.dataset.teamId;
        void openTeamDetail(row.dataset.teamId);
        if (changed) enterOnce(document.getElementById("team-detail-card"));
      };
      row.addEventListener("click", open);
      row.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          open();
        }
      });
    });
  }

  function renderTeamSharedRepertoires(teamId, sharedReps) {
    renderTeamTabCounts({ repertoires: sharedReps.length });
    const container = document.getElementById("team-shared-repertoires");
    if (!container) return;
    if (!sharedReps.length) {
      // Someone who can share sees the blank line to fill instead.
      container.innerHTML = document.getElementById("team-share-rep")?.hidden === false ? "" : html`<div class="empty-state">No repertoires shared yet.</div>`;
      return;
    }
    const manages = ["owner", "admin"].includes(teamsState.teams?.find((team) => team.id === teamId)?.role);
    container.innerHTML = html`${sharedReps
      .map((item) => {
        const id = item.id;
        const name = item.name;
        const isMine = item.owner_user_id === appState.accountUserId;
        const owner = isMine ? "You" : item.owner_display_name;
        // Your own share: its role is a control. Someone else's: the role as a
        // badge (what it allows on hover), and Copy where it is allowed. Stop
        // sharing is the owner's and the team's managers' (server-enforced).
        const unshare = isMine || manages ? html`<button type="button" class="btn icon team-remove team-unshare" data-rep-id="${id}" data-rep-name="${name}" title="Stop sharing" aria-label="Stop sharing ${name}"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>` : "";
        const tail = isMine
          ? html`<select class="team-role-select team-share-role" data-rep-id="${id}" aria-label="Role for ${name}">${GRANT_ROLES.map((r) => html`<option value="${r}"${r === item.role ? " selected" : ""}>${roleLabel(r)}</option>`)}</select>${unshare}`
          : html`<span class="team-role-badge share-role-badge" title="${roleAllows(item.role)}">${roleLabel(item.role)}</span>${canCopy(item.role) ? html`<button type="button" class="btn tool named team-copy" data-rep-id="${id}">${toolFace("copy", "Copy to Library")}</button>` : ""}${unshare}`;
        return html`
        <div class="mem-row team-shared-rep-row" data-repertoire-id="${id}">
          ${positionThumbnail(item.fen, item.color, { parseFenBoard, pieceSvg }, item.last_move || "")}<span class="color-dot ${item.color}"></span>
          <span class="mem-id" role="button" tabindex="0" aria-label="Open ${name}">
            <span class="name">${name}</span>
            <span class="sub">${owner}${isMine ? "" : html`<span class="sub-role"> · ${roleLabel(item.role)}</span>`}</span>
          </span>
          <span class="team-member-tail">${tail}</span>
        </div>`;
      })}`;
    container.querySelectorAll(".team-shared-rep-row").forEach((row) => {
      const open = () => editRepertoire(row.dataset.repertoireId);
      row.addEventListener("click", (event) => {
        if (event.target.closest(".team-member-tail")) return;
        open();
      });
      row.querySelector(".mem-id")?.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          open();
        }
      });
    });
    container.querySelectorAll(".team-share-role").forEach((sel) => {
      sel.addEventListener("change", () => changeTeamShareRole(teamId, sel.dataset.repId, sel.value));
    });
    container.querySelectorAll(".team-unshare").forEach((btn) => {
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        unshareRepertoireFromTeam(teamId, btn.dataset.repId, btn.dataset.repName);
      });
    });
    container.querySelectorAll(".team-copy").forEach((btn) => {
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        copySharedRepertoire(btn.dataset.repId);
      });
    });
  }

  return {
    invalidateRequests: () => { loadSeq++; },
    loadTeams,
    renderTeamsList,
    renderTeamSharedRepertoires,
    selectTeamPane,
    renderTeamTabCounts,
    bindTeamTabs,
    renderTeamEmptyCard,
  };
}
