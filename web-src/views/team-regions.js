import { html } from "../html.js";

// What a Teams load fills (shape.js): the directory, then the open team.
export const TEAM_PANELS = ["team-members", "team-shared-repertoires"];
export const TEAM_REGIONS = ["teams-list", "team-detail-name", ...TEAM_PANELS, "team-add-member", "team-share-rep", "team-detail-invite", "team-detail-rename", "team-detail-delete"];

// The directory already says how many members a team has: hold their places, so
// the boards below don't move when the names land.
export const memberPlaces = (count) => Array.from({ length: Math.min(count || 0, 40) }, () => html`<div class="mem-row team-member-row is-skeleton" inert aria-hidden="true"><span class="avatar sm skeleton-text">M</span><span class="mem-id"><span class="name skeleton-text">Member</span></span><span class="team-member-tail"><span class="team-role-badge r-member skeleton-text">Member</span></span></div>`).join("");
