import { html } from "../html.js";
import { nounOf } from "../plural.js";
import { moveNumberLabel, plyMoveLabel } from "./replay-board.js";

// The Games page opens on one decision: the single thing in this sample most
// worth fixing, said in a sentence, with the action that fixes it. Ranking:
// a prepared move you forgot (drillable) beats a branch opponents play that
// you have no answer to, which beats games outside every repertoire. A clean
// sample says so and asks for nothing.

const hasMoves = (game) => (game?.move_san_history || []).length > 0;

export function pickGamesLead(games = [], hotspots = []) {
  if (!games.length) return null;
  const forgot = hotspots.find((spot) => spot.kind === "user-error");
  if (forgot) {
    const game = forgot.sampleGame;
    const drill = Boolean(forgot.expected_node_id && forgot.repertoire_id);
    return {
      tone: "bad",
      hotspot: forgot,
      act: drill ? "train" : "analyze",
      index: forgot.sampleIndex,
      label: drill && forgot.expected_move_san ? `Drill ${forgot.expected_move_san}` : "Analyze",
      game,
    };
  }
  const branch = hotspots.find((spot) => spot.kind === "left-prep" && spot.repertoire_id);
  if (branch) {
    return { tone: "warn", hotspot: branch, act: "build", index: branch.sampleIndex, label: "Add a reply", game: branch.sampleGame };
  }
  const outside = games.map((game, index) => ({ game, index })).filter(({ game }) => !game.repertoire_name && hasMoves(game));
  if (outside.length) {
    return { tone: "none", outside: outside.length, total: games.length, act: "analyze", index: outside[0].index, label: "Analyze", game: outside[0].game };
  }
  return { tone: "good", total: games.length };
}

function sentenceHtml(lead) {
  const spot = lead.hotspot;
  const times = spot && spot.count > 1 ? html` in ${spot.count} games` : "";
  if (lead.tone === "bad") {
    const played = plyMoveLabel(spot.departure_ply, spot.sampleGame.move_san_history) || moveNumberLabel(spot.departure_ply);
    const expected = spot.expected_move_san ? html` Your move there is <b class="lead-move lead-mine">${spot.expected_move_san}</b>.` : "";
    return html`You left <b class="lead-name">${spot.repertoire_name || "your repertoire"}</b> with <b class="lead-move">${played}</b>${times}.${expected}`;
  }
  if (lead.tone === "warn") {
    const played = plyMoveLabel(spot.departure_ply, spot.sampleGame.move_san_history) || moveNumberLabel(spot.departure_ply);
    return html`Opponents leave <b class="lead-name">${spot.repertoire_name}</b> with <b class="lead-move">${played}</b>${times}, and you have no answer prepared.`;
  }
  if (lead.tone === "none") {
    return html`${lead.outside} of ${lead.total} ${nounOf(lead.total, "game")} ran outside every repertoire.`;
  }
  return html`All ${lead.total} ${nounOf(lead.total, "game")} stayed in your preparation.`;
}

export function gamesLeadHtml(lead) {
  if (!lead) return "";
  const action = lead.act
    ? html`<button type="button" class="btn${lead.act === "analyze" ? "" : " primary"}" data-act="${lead.act}" data-index="${lead.index}">${lead.label}</button>`
    : "";
  const show = lead.hotspot
    ? html`<button type="button" class="btn ghost" data-lead-hotspot="${lead.hotspot.key}">Show position</button>`
    : "";
  return html`<section class="lead" data-tone="${lead.tone}" aria-label="Next step"><p class="lead-text">${sentenceHtml(lead)}</p>${action || show ? html`<div class="lead-actions">${action}${show}</div>` : ""}</section>`;
}
