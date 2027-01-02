import { beforeEach, expect, it, vi } from "vitest";
import { appState, analysisState, boards } from "./core/state.js";
import { applyStoredSources } from "./views/shared/source-store.js";
import { myNames, orientAnalysisFromPgn, typedNameLanded } from "./analyze-own-side.js";

const game = (white, black) => `[White "${white}"]\n[Black "${black}"]\n\n1. e4 *`;
const sources = (...external) => applyStoredSources({ games_source: { linkedMode: "all", accountIds: [], external } });

beforeEach(() => {
  appState.lichessUsername = "";
  appState.lichessAccounts = [];
  boards.analysis = { orientation: "white", setOrientation: vi.fn(function (side) { this.orientation = side; }) };
});

it("takes the one name typed into Games as the player's while none is linked", () => {
  sources("Kev");
  expect(myNames()).toEqual(["Kev"]);
  orientAnalysisFromPgn(game("Zoe", "kev"), { opened: true });
  expect(boards.analysis.orientation).toBe("black");
  sources("Kev", "Friend");
  expect(myNames()).toEqual([]);
  sources("Friend");
  appState.lichessUsername = "Kev";
  expect(myNames()).toEqual(["Kev"]);
});

it("stands a game or position that is nobody's with White at the bottom", () => {
  sources();
  for (const pgn of [game("A", "B"), '[FEN "8/8/8/8/8/4k3/4p3/4K3 b - - 0 1"]\n\n*']) {
    boards.analysis.orientation = "black";
    orientAnalysisFromPgn(pgn, { opened: true });
    expect(boards.analysis.orientation).toBe("white");
  }
  // The box's live re-parse leaves the board as the reader turned it.
  boards.analysis.orientation = "black";
  orientAnalysisFromPgn("1. e4 *");
  expect(boards.analysis.orientation).toBe("black");
});

it("turns the restored game once the typed name arrives", () => {
  sources();
  analysisState.analysis = { pgn: game("Zoe", "Kev"), moves: [] };
  const refresh = vi.fn();
  expect(typedNameLanded(refresh)).toBe(false);
  sources("Kev");
  expect(typedNameLanded(refresh)).toBe(true);
  expect(refresh).toHaveBeenCalledOnce();
  expect(boards.analysis.orientation).toBe("black");
});
