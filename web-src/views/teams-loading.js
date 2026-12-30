import { html } from "../html.js";
import { paintShape } from "../shape.js";
import { TEAM_REGIONS } from "./team-regions.js";
import { teamsState } from "../core/state.js";
import { PHONE_QUERY } from "../phone-layout.js";
import teamsStylesHref from "./teams.css?url";

let stylesReady;
function ensureStyles() {
  return stylesReady ||= new Promise((resolve, reject) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = teamsStylesHref;
    link.blocking = "render";
    link.onload = resolve;
    link.onerror = () => { link.remove(); stylesReady = null; reject(new Error("Teams styles could not load")); };
    document.head.append(link);
  });
}
// The complete skeleton uses the same stylesheet as the settled workspace.
void ensureStyles().catch(() => {});

// Paint the entire workspace before either lazy module is available.
function paintTeamsLoading() {
  const list = document.getElementById("teams-list");
  if (!paintShape("teams", TEAM_REGIONS)) {
    list.innerHTML = html`<div class="team-row is-skeleton" inert aria-hidden="true"><span class="tr-text"><span class="name skeleton-text">Team name</span><span class="sub skeleton-text">Members</span></span></div>`;
  }
  list.setAttribute("aria-busy", "true");
  document.querySelector("#view-teams .team-empty").hidden = true;
  const detail = document.getElementById("team-detail-card");
  if (!globalThis.matchMedia(PHONE_QUERY).matches && document.getElementById("team-members").children.length) {
    detail.hidden = false;
    detail.inert = true;
    detail.setAttribute("aria-busy", "true");
  }
  document.getElementById("teams-search").disabled = true;
  document.getElementById("teams-new").disabled = true;
  document.querySelector('[data-mirror="#teams-new"]').disabled = true;
}

function paintTeamsLoadError(retry) {
  document.getElementById("team-detail-card").hidden = true;
  document.querySelector("#view-teams .incoming").hidden = true;
  const list = document.getElementById("teams-list");
  list.setAttribute("aria-busy", "false");
  list.innerHTML = html`<div role="alert" class="empty-state">Teams could not load. <button class="btn sm" type="button" data-reload>Retry</button></div>`;
  list.querySelector("button").onclick = retry;
}

export function loadTeamsWithShell(load) {
  if (!document.querySelector("#teams-list .team-row:not(.is-skeleton)")) paintTeamsLoading();
  return ensureStyles().then(load).catch(() => paintTeamsLoadError(() => loadTeamsWithShell(load)));
}

export function clearTeamDetail(render) {
  teamsState.selectedTeamId = null;
  const card = document.getElementById("team-detail-card");
  if (card) { card.hidden = true; card.inert = false; }
  render?.();
}
