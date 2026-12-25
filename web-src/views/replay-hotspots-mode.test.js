import { afterEach, describe, expect, it } from "vitest";
import { html as safeHtml } from "../html.js";

import { createReplayView } from "./replay.js";

// Cross-game hotspots in the Games ledger: the mode toggle, the hotspot rows,
// the hotspot focus and the switch back to a single game.

const RENDERERS = {
  parseFenBoard: (fen) => {
    const squares = {};
    fen.split(" ")[0].split("/").forEach((rankText, rankIndex) => {
      let fileIndex = 0;
      const rank = 8 - rankIndex;
      for (const char of rankText) {
        if (/\d/.test(char)) fileIndex += Number(char);
        else {
          squares[`${"abcdefgh"[fileIndex]}${rank}`] = char;
          fileIndex += 1;
        }
      }
    });
    return squares;
  },
  pieceSvg: (piece) => safeHtml`<svg data-piece="${piece}"></svg>`,
};

const userErrorGame = {
  lichess_id: "abc123",
  white: "opp_one",
  black: "me_user",
  result: "0-1",
  user_color: "black",
  in_repertoire: true,
  matched_plies: 3,
  departure_ply: 4,
  departure_move_uci: "d7d5",
  departure_reason: "user_left_preparation",
  repertoire_id: "rep-1",
  repertoire_name: "Caro-Kann: Advance",
  move_san_history: ["e4", "c6", "Nf3", "d5"],
  expected_move_uci: "e7e6",
  expected_move_san: "e6",
  expected_node_id: "n3",
  last_matched_node_id: "n2",
  training_recorded: true,
  source_account: "self",
};

const stayedGame = {
  lichess_id: "def456",
  white: "me_user",
  black: "opp_two",
  result: "1-0",
  user_color: "white",
  in_repertoire: true,
  matched_plies: 2,
  departure_ply: null,
  departure_move_uci: null,
  departure_reason: "game_stayed_in_preparation",
  repertoire_id: "rep-1",
  repertoire_name: "Caro-Kann: Advance",
  move_san_history: ["e4", "c6", "d4", "d5"],
  expected_move_uci: null,
  expected_move_san: null,
  training_recorded: false,
  source_account: "self",
};

afterEach(() => {
  globalThis.document = undefined;
});

describe("replay hotspots mode", () => {
  function multiGame(overrides = {}) {
    return { ...userErrorGame, ...overrides };
  }

  // A container stub with synthetic controls: the seg buttons and the hotspot
  // game entries capture their click bindings so a test can fire them once.
  function harness() {
    const results = {
      get innerHTML() { return this._html ?? ""; },
      set innerHTML(value) { this._html = String(value); },
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    const summary = { hidden: true, innerHTML: "", querySelectorAll: () => [] };
    globalThis.document = {
      getElementById: (id) => (id === "replay-results" ? results : id === "replay-summary" ? summary : null),
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    const toggles = [];
    const control = (dataset) => {
      const el = { dataset, fn: null, addEventListener: (_type, fn) => { el.fn = fn; } };
      return el;
    };
    const modeBtns = [control({ replayMode: "games" }), control({ replayMode: "hotspots" })];
    const entries = [0, 1, 2].map((i) => control({ index: String(i) }));
    results.querySelectorAll = (sel) => {
      if (sel === "[data-replay-mode]") return modeBtns;
      if (sel === ".hs-game[data-index]") return entries;
      return [];
    };
    const view = createReplayView({
      boardRenderers: RENDERERS,
      getReplayFilter: () => null,
      getOpenGameIndex: () => undefined,
      onToggleFilter: () => {},
      onToggleGame: (index, wasOpen) => toggles.push([index, wasOpen]),
      onTrainMiss: () => {},
      onBuildReply: () => {},
      onAnalyze: () => {},
      isOwnAccount: (account) => account === "self",
    });
    return {
      results, summary, view, toggles,
      clickHotspotsMode: () => modeBtns[1].fn?.(),
      clickEntry: (i) => entries[i].fn?.({ stopPropagation: () => {} }),
    };
  }

  const threeLeakGames = () => [
    multiGame({ lichess_id: "a", result: "0-1" }),
    multiGame({ lichess_id: "b", result: "1-0" }),
    multiGame({ lichess_id: "c", result: "1/2-1/2" }),
  ];

  it("offers the Hotspots seg with counts whenever departures repeat", () => {
    const h = harness();
    h.view.renderReplayResults({ games: threeLeakGames() });
    const html = String(h.results.innerHTML);
    expect(html).toContain("replay-mode-seg");
    expect(html).toContain('data-replay-mode="games" aria-pressed="true">Games 3</button>');
    expect(html).toContain('data-replay-mode="hotspots" aria-pressed="false">Hotspots 1</button>');
  });

  it("hides the seg when no game left preparation", () => {
    const h = harness();
    h.view.renderReplayResults({ games: [stayedGame] });
    expect(String(h.results.innerHTML)).not.toContain("replay-mode-seg");
  });

  it("lists the prepared answer for a hotspot and the departure for each game", () => {
    const games = threeLeakGames();
    const h = harness();
    h.view.renderReplayResults({ games });
    h.clickHotspotsMode();
    const html = String(h.results.innerHTML);
    expect(html).toContain("lr-hotspot");
    expect(html).toContain("data-hotspot-key=");
    expect(html).toContain("2… d5");
    expect(html).toContain('class="num">2… e6</span>');
    expect(html).toContain("Caro-Kann: Advance");
    expect(html).toContain("×3 · 50%");
    expect(html).toContain('class="hs-wdl num"');
    // The focus pane shows the hotspot: count line, actions and the games list.
    expect(html).toContain("in 3 games");
    expect(html).toContain("1W · 1D · 1L");
    expect(html).toContain('data-act="train"');
    expect(html).toContain("hs-games");
    expect(html.match(/class="hs-game"/g)).toHaveLength(3);
    // No game rows in this mode.
    expect(html).not.toContain('data-index="0" aria-pressed');
  });

  it("selects a hotspot row and keeps the split layout", () => {
    const games = threeLeakGames();
    const h = harness();
    h.view.renderReplayResults({ games });
    h.clickHotspotsMode();
    const html = String(h.results.innerHTML);
    expect(html).toContain('class="triage has-focus"');
    expect(html).toMatch(/lr lr-hotspot is-open/);
    expect(html).toContain('data-testid="replay-focus-board"');
    expect(html).toContain("focus-timeline");
  });

  it("switches to the game when a hotspot entry is clicked", () => {
    const games = threeLeakGames();
    const h = harness();
    h.view.renderReplayResults({ games });
    h.clickHotspotsMode();
    h.clickEntry(2);
    expect(h.toggles).toEqual([[2, false]]);
  });

  it("resets to games mode when a fresh payload has no hotspots", () => {
    const games = threeLeakGames();
    const h = harness();
    h.view.renderReplayResults({ games });
    h.clickHotspotsMode();
    expect(String(h.results.innerHTML)).toContain("lr-hotspot");
    h.view.renderReplayResults({ games: [stayedGame] });
    const html = String(h.results.innerHTML);
    expect(html).not.toContain("lr-hotspot");
    expect(html).not.toContain("replay-mode-seg");
    expect(html).toContain('data-index="0"');
  });
});
