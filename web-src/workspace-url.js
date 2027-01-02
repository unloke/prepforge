// Workspace deep-link codec. The hash encodes the active view and what it shows:
// Repertoire's tree and position, Analyze's saved game and position, Scout's players. Query strings such as
// ?join= stay untouched so invite links keep working.

import { ANALYSIS_ROOT_PATH, isAnalysisNodePath } from "./analyze-node-path.js";

export const WORKSPACE_VIEWS = [
  "dashboard",
  "analyze",
  "build",
  "train",
  "replay",
  "teams",
  "settings",
];

// Games and Scout share the `replay` view internally (two panels in one
// section) but have distinct deep links: #/games and #/scout. They are URL
// aliases, not separate views — the canonical location is always
// { view: "replay", replaySection }.

// Replay tabs must update the section before changing views. switchView owns
// the single history push; the section setter only prepares the canonical URL.
export function activateWorkspaceTab(
  { view, replaySection },
  { setReplaySection, switchView },
) {
  if (replaySection) {
    setReplaySection(replaySection, { focus: true, syncUrl: false });
  }
  switchView(view);
}

// A link opened with a modifier belongs to the browser: a new tab or window.
export const opensElsewhere = (event) => !!event && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey);

const VIEW_SET = new Set(WORKSPACE_VIEWS);

function asReplaySection(raw) {
  const section = String(raw || "").toLowerCase();
  return section === "scout" ? "scout" : "games";
}

function asView(raw) {
  const view = String(raw || "").toLowerCase();
  return VIEW_SET.has(view) ? view : "dashboard";
}

function asPly(raw) {
  const ply = Number(raw);
  if (!Number.isFinite(ply) || ply < 0) return null;
  return Math.floor(ply);
}

// A selected position, by its moves. Repertoire always names one this way. In
// Analyze a mainline position is named by its ply alone, so the
// node is only carried when it names a branch — an ordinary `#/analyze?ply=5` link
// keeps its shape. The node value is the position's stable identity: `root` or the
// root-to-node UCI path (`e2e4-d7d6`). A `v<seq>` id is NOT accepted: sequence
// numbers come from creation order live but from depth-first order after a reload,
// so a saved number can name a different branch (or none).
function asNodePath(raw) {
  const node = String(raw || "").trim();
  return isAnalysisNodePath(node) && node !== ANALYSIS_ROOT_PATH ? node : null;
}

// Whose Scout report is open: the Lichess names and the colour looked at.
function asScoutReport(names, color) {
  const usernames = String(names || "").split(",").filter((name) => /^[\w-]{2,30}$/.test(name));
  return usernames.length ? { usernames, color: color === "white" || color === "black" ? color : "both" } : null;
}

export function formatWorkspaceHash({ view, replaySection, repertoireId, ply, node, settingsArea, trainMode, roundId, gameId, scoutReport } = {}) {
  const rawView = String(view || "").toLowerCase();
  // Canonical form: replay + section always serializes to the section alias
  // (#/games or #/scout). Accepting a bare { view: "games"/"scout" } keeps
  // callers from needing to know the internal view name.
  let v;
  let section = null;
  if (rawView === "games" || rawView === "scout") {
    v = "replay";
    section = asReplaySection(rawView);
  } else {
    v = asView(rawView);
    if (v === "replay") section = asReplaySection(replaySection || "games");
  }
  const hashView = v === "settings" && /^(account|appearance|board|engine)$/.test(settingsArea)
    ? `settings/${settingsArea}` : section || v;
  const params = new URLSearchParams();
  if (repertoireId) params.set("rep", String(repertoireId));
  if (v === "train" && (trainMode === "all_lines" || trainMode === "smart")) params.set("mode", trainMode);
  if (v === "train" && roundId) params.set("round", String(roundId));
  if (v === "analyze" && gameId) params.set("game", String(gameId));
  if (section === "scout" && scoutReport?.usernames?.length) {
    params.set("player", scoutReport.usernames.join(","));
    if (scoutReport.color !== "both") params.set("color", scoutReport.color);
  }
  const plyNum = asPly(ply);
  if (plyNum && plyNum > 0) params.set("ply", String(plyNum));
  const nodeId = asNodePath(node);
  if (nodeId) params.set("node", nodeId);
  const query = params.toString();
  return query ? `#/${hashView}?${query}` : `#/${hashView}`;
}

export function parseWorkspaceHash(hash) {
  const raw = String(hash || "").replace(/^#/, "");
  const trimmed = raw.replace(/^\/+/, "");
  if (!trimmed) {
    return { view: "dashboard", replaySection: null, repertoireId: null, ply: null, node: null };
  }
  const qIndex = trimmed.indexOf("?");
  const viewPart = qIndex >= 0 ? trimmed.slice(0, qIndex) : trimmed;
  const queryPart = qIndex >= 0 ? trimmed.slice(qIndex + 1) : "";
  const params = new URLSearchParams(queryPart);
  const ply = asPly(params.get("ply"));
  const node = asNodePath(params.get("node"));
  const rep = params.get("rep");
  const slug = String(viewPart.split("/")[0] || "").toLowerCase();
  if (slug === "games" || slug === "scout" || slug === "replay") {
    const scoutReport = slug === "scout" && asScoutReport(params.get("player"), params.get("color"));
    return {
      ...(scoutReport ? { scoutReport } : {}),
      view: "replay",
      replaySection: asReplaySection(slug === "replay" ? "games" : slug),
      repertoireId: rep ? String(rep) : null,
      ply: ply && ply > 0 ? ply : null,
      node: null,
    };
  }
  const trainMode = params.get("mode");
  return {
    view: asView(slug),
    ...(slug === "train" && (trainMode === "all_lines" || trainMode === "smart") ? { trainMode } : {}),
    ...(slug === "train" && params.get("round") ? { roundId: params.get("round") } : {}),
    ...(slug === "settings" && /^(account|appearance|board|engine)$/.test(viewPart.split("/")[1])
      ? { settingsArea: viewPart.split("/")[1] } : {}),
    replaySection: null,
    repertoireId: rep ? String(rep) : null,
    ply: ply && ply > 0 ? ply : null,
    node,
    ...(slug === "analyze" && params.get("game") ? { gameId: params.get("game") } : {}),
  };
}

export function parseWorkspaceLocation(href) {
  const url = new URL(String(href), "http://prepforge.local/");
  return parseWorkspaceHash(url.hash);
}

export function serializeWorkspaceLocation(loc, currentHref) {
  const url = new URL(String(currentHref || "http://prepforge.local/"), "http://prepforge.local/");
  const settingsArea = loc.view === "settings" ? parseWorkspaceHash(url.hash).settingsArea : undefined;
  return `${url.pathname}${url.search}${formatWorkspaceHash({ settingsArea, ...loc })}`;
}

// Views whose URL carries the open repertoire: only the builder shows one.
// Analyze's coach reads the book lines of every active repertoire rather than
// one named in the URL, so a rep= on an Analyze link would be a leftover from
// whatever Build last opened. Train carries the repertoire its queue drills
// instead (see trainQueueRepertoireId).
export const REPERTOIRE_VIEWS = Object.freeze(["build"]);
const REPERTOIRE_VIEW_SET = new Set(REPERTOIRE_VIEWS);

// The one repertoire Train's queue is drilling. A smart queue over all active
// repertoires (mixed) drills none, and a repertoire merely opened in Build is
// not what Train is set to — so neither may name one in the URL.
export function trainQueueRepertoireId(state) {
  return state.smart && !state.smart.mixed ? state.smart.repertoireId || null : null;
}

export function workspaceLocationFromState(state = {}) {
  const view = asView(state.currentView || state.view);
  const activeTrainMode = state.smart?.rehearse && !state.trainResult ? "all_lines" : state.smart?.mixed && !state.trainResult ? "smart" : null;
  const pendingTrain = view === "train" ? state.trainPendingRoute : null;
  return {
    view,
    ...(view === "train" && (activeTrainMode || pendingTrain?.trainMode) ? { trainMode: activeTrainMode || pendingTrain.trainMode } : {}),
    // A round of picked moves (a branch, the missed ones) is found by its own id;
    // the others by their scope.
    ...(view === "train" && state.smart?.picked && !state.trainResult ? { roundId: state.smart.sessionId } : {}),
    replaySection:
      view === "replay"
        ? asReplaySection(state.replaySection || state.replay_section)
        : null,
    ...(view === "replay" && state.scoutReport ? { scoutReport: state.scoutReport } : {}),
    repertoireId:
      view === "train"
        ? trainQueueRepertoireId(state) || pendingTrain?.repertoireId || null
        : REPERTOIRE_VIEW_SET.has(view)
          ? (state.buildLoading && state.buildLoadTarget) ||
            (state.build && state.build.repertoire_id) ||
            state.trainingRepertoireId ||
            state.repertoireId ||
            null
          : null,
    ply:
      (state.currentView || state.view) === "analyze"
        ? asPly(state.analysisPly) || null
        : null,
    // An off-mainline Analyze position: the ply names a mainline move, so a branch
    // needs its node path to come back as the same position after a reload, a
    // shared link or Back/Forward.
    node:
      view === "analyze"
        ? asNodePath(state.analysisNodePath)
        : view === "build" ? asNodePath(state.buildNodePath) : null,
    // The saved review on the board, so the address opens it in any browser.
    ...(view === "analyze" && state.analysis?.game_id ? { gameId: state.analysis.game_id } : {}),
  };
}
