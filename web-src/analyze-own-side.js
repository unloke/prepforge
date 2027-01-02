import { analysisState, appState, boards } from "./core/state.js";
import { pgnHeaderTags as analyzeHeaderTags } from "./analyze-pgn.js";
import { pgnPlayers, selfSide, sideIsOpen, taggedSide, withSide } from "./analyze-orient.js";
import { readSourceStore } from "./views/shared/source-store.js";

// Which side of the Analyze game is the player, and the board turned to it.

let lastOrientedPgnPlayers = "";
// Point Analyze's board at the user's side of a game they played: match either
// player name against every linked Lichess identity (plus the account the game
// came from). A game or position that is nobody's stands with White at the bottom,
// not the way the last one was turned.
export function orientAnalysisForSelf(white, black, extraNames = [], pgn = "") {
  if (!boards.analysis) return;
  // Remember the pair here: every caller (a recall, a fetched game, a paste)
  // funnels through this, so the debounced re-parse of the same names never
  // undoes a manual flip.
  lastOrientedPgnPlayers = `${white || ""}
${black || ""}`;
  const side = selfSide(white, black, [...myNames(), ...extraNames]);
  const bottom = side || taggedSide(analyzeHeaderTags(pgn));
  boards.analysis.setOrientation(bottom || "white");
}

// Which side of the Analyze game is the user ("white" | "black" | null): the PGN box's
// White/Black tags, else the recalled analysis, matched against linked Lichess names.
export function analysisSelfSide() {
  const tags = analyzeHeaderTags(analysisState.analysis?.pgn ?? document.getElementById("pgn-input")?.value ?? "");
  return taggedSide(tags) || linkedSide(tags);
}

function linkedSide(tags) {
  const analysis = analysisState.analysis || {};
  return selfSide(tags.White || analysis.white, tags.Black || analysis.black, myNames());
}

const linkedNames = () => [appState.lichessUsername, ...(appState.lichessAccounts || []).map((a) => a.username)].filter(Boolean);

// The player's own names: the linked accounts or, with none, the one name typed into Games.
export function myNames() {
  const linked = linkedNames();
  const typed = linked.length ? [] : readSourceStore("games").external;
  return typed.length === 1 ? typed : linked;
}

// A typed name arrives with the settings, maybe after Analyze is back on screen: the board
// turns to the player's side and the history is read again for its results. Returns
// whether the game on the board is theirs.
export function typedNameLanded(refreshHistory) {
  if (linkedNames().length || !myNames().length) return false;
  refreshHistory();
  const side = linkedSide(analyzeHeaderTags(analysisState.analysis?.pgn || ""));
  if (side) boards.analysis?.setOrientation(side);
  return !!side;
}

// A game between names none of which is linked (chess.com, over the board): the side the
// reader turns to the bottom is theirs. It is written into the game's own PGN, so it is
// still theirs after a reload or from the history. Returns whether their side changed.
export function claimAnalysisSide(side) {
  const analysis = analysisState.analysis;
  const tags = analyzeHeaderTags(analysis?.pgn || "");
  if (!analysis?.moves?.length || linkedSide(tags) || !sideIsOpen(tags) || taggedSide(tags) === side) return false;
  analysis.pgn = withSide(analysis.pgn, side);
  analysisState.analysisPgnStale = true;
  return true;
}

// Same, for a PGN the user pasted or dropped: read its White/Black headers.
// Re-orients when it is opened or the pair of names changes, so the debounced re-parse on
// every keystroke never undoes a manual flip.
export function orientAnalysisFromPgn(text, { opened = false } = {}) {
  const { white, black } = pgnPlayers(text);
  const key = `${white}
${black}`;
  // A game just opened is oriented whatever it names; the box's live re-parse is not.
  if (!opened && (key === lastOrientedPgnPlayers || (!white && !black))) return;
  lastOrientedPgnPlayers = key;
  orientAnalysisForSelf(white, black, [], text);
}
