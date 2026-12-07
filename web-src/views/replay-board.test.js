import { describe, expect, it } from "vitest";
import { html as safeHtml } from "../html.js";

import {
  bindFocusScrub,
  moveNumberLabel,
  plyMoveLabel,
  replayDecisionPly,
  replayFocusPosition,
  replayPositionAtPly,
  replayTimelineHtml,
} from "./replay-board.js";

// The Caro-Kann scene: black leaves prep at ply 4 (2… d5) where e6 was prepared.
const game = {
  move_san_history: ["e4", "c6", "Nf3", "d5", "exd5", "cxd5"],
  matched_plies: 3,
  departure_ply: 4,
  departure_move_uci: "d7d5",
  expected_move_uci: "e7e6",
  user_color: "black",
};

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

describe("replayPositionAtPly", () => {
  it("returns the position, last move and orientation for any ply", () => {
    expect(replayDecisionPly(game)).toBe(3);
    const at2 = replayPositionAtPly(game, 2);
    expect(at2.fen).toContain(" w ");
    expect(at2.lastUci).toBe("c7c6");
    expect(at2.orientation).toBe("black");
    expect(at2.arrows).toEqual([]);
    const start = replayPositionAtPly(game, 0);
    expect(start.lastUci).toBeNull();
    expect(start.fen).toContain("rnbqkbnr/pppppppp");
  });

  it("adds the expected and played arrows only at the decision ply", () => {
    const decision = replayPositionAtPly(game, 3);
    expect(decision.arrows).toEqual([
      { from: "e7", to: "e6", tone: "good" },
      { from: "d7", to: "d5", tone: "bad" },
    ]);
    expect(replayPositionAtPly(game, 4).arrows).toEqual([]);
    expect(replayPositionAtPly(game, 2).arrows).toEqual([]);
  });

  it("drops an expected move that is illegal on the position", () => {
    const stale = { ...game, expected_move_uci: "e1e2" };
    const decision = replayPositionAtPly(stale, 3);
    expect(decision.arrows).toEqual([{ from: "d7", to: "d5", tone: "bad" }]);
  });

  it("clamps out-of-range plies and tolerates broken histories", () => {
    expect(replayPositionAtPly(game, 99).fen).toBe(replayPositionAtPly(game, 6).fen);
    expect(replayPositionAtPly({ move_san_history: ["e4", "bogus!!"] }, 2)).toBeNull();
    expect(replayPositionAtPly({ move_san_history: [] }, 0)).toBeNull();
  });

  it("builds the handoff position with both UCIs", () => {
    const focus = replayFocusPosition(game);
    expect(focus.expectedUci).toBe("e7e6");
    expect(focus.playedUci).toBe("d7d5");
    expect(focus.orientation).toBe("black");
  });
});

describe("replayTimelineHtml", () => {
  it("draws proportional ticks with the departure marked and a reset", () => {
    const html = String(replayTimelineHtml(game, "bad"));
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Opening timeline"');
    expect(html).toContain('class="ft-tick dep t-bad" data-ply="4"');
    expect(html.match(/ft-tick inprep/g)).toHaveLength(4); // plies 0–3 are in prep
    expect(html).toContain("data-focus-reset");
    expect(html).toContain("focus-scrub-readout");
    expect(html).toContain('title="2… d5"');
    // Game ends at ply 6: ticks run 0..6, capped by the horizon, never past it.
    expect(html.match(/class="ft-tick/g)).toHaveLength(7);
    // The phone's move strip: one button per move, prep moves green, the departure toned.
    expect(html.match(/class="ft-move[ "]/g)).toHaveLength(6);
    expect(html).toContain('class="ft-move dep t-bad" data-ply="4"');
    expect(html.match(/ft-move inprep/g)).toHaveLength(3);
  });

  it("extends the horizon past deep departures but not past the game", () => {
    const deep = {
      ...game,
      departure_ply: 30,
      move_san_history: Array.from({ length: 40 }, (_, i) => (i % 2 ? "Nc6" : "Nf3")),
    };
    const html = String(replayTimelineHtml(deep, "bad"));
    expect(html).toContain('data-ply="36"');
    expect(html).not.toContain('data-ply="37"');
  });
});

describe("bindFocusScrub", () => {
  // A minimal fake DOM: the binder only needs querySelector, listeners and
  // innerHTML assignment on the board.
  function harness() {
    const listeners = {};
    const zones = [];
    const board = { innerHTML: "" };
    const readout = { textContent: "" };
    const focusEl = {
      dataset: {},
      querySelector: (sel) => (sel === ".focus-board" ? board : sel === ".focus-scrub-readout" ? readout : null),
      querySelectorAll: () => zones,
      addEventListener: (type, fn) => {
        listeners[type] = fn;
      },
    };
    for (const name of ["timeline", "moveline"]) {
      const zoneListeners = {};
      zones.push({
        name,
        addEventListener: (type, fn) => {
          zoneListeners[type] = fn;
        },
        fire: (type) => zoneListeners[type]?.(),
      });
    }
    bindFocusScrub(focusEl, game, RENDERERS, { note: "You left prep" });
    const make = (ply) => {
      const el = {
        dataset: { ply: String(ply) },
        closest: (sel) => (sel === "[data-ply]" ? el : sel.includes("focus-timeline") ? zones[0] : null),
      };
      return el;
    };
    return { listeners, board, readout, zones, tick: make };
  }

  const htmlOf = (board) => String(board.innerHTML);

  it("paints the decision point first, with both arrows and the departure readout", () => {
    const { board, readout } = harness();
    expect(htmlOf(board)).toContain('class="replay-arrows"');
    expect(htmlOf(board)).toContain('class="t-good"');
    expect(htmlOf(board)).toContain('class="t-bad"');
    expect(readout.textContent).toBe("2. Nf3");
  });

  it("previews the hovered ply on the board without arrows", () => {
    const { listeners, board, readout, tick } = harness();
    listeners.pointerover({ target: tick(1) });
    expect(htmlOf(board)).not.toContain('class="replay-arrows"');
    expect(htmlOf(board)).toContain('data-square="e4"');
    expect(readout.textContent).toBe("1. e4");
  });

  it("names the departure in the readout when scrubbing over it", () => {
    const { listeners, readout, tick } = harness();
    listeners.pointerover({ target: tick(4) });
    expect(readout.textContent).toBe("2… d5 · You left prep");
  });

  it("locks a clicked ply and restores it when the pointer leaves the zone", () => {
    const { listeners, board, zones, tick } = harness();
    listeners.click({ target: tick(1) });
    expect(htmlOf(board)).toContain('data-square="e4"');
    listeners.pointerover({ target: tick(3) });
    // Ply 3 is the decision point: hovering it previews the arrows…
    expect(htmlOf(board)).toContain('class="replay-arrows"');
    // …but leaving the zone restores the LOCKED ply 1, not the decision.
    zones[0].fire("pointerleave");
    expect(htmlOf(board)).not.toContain('class="replay-arrows"');
    expect(htmlOf(board)).toContain('data-square="e4"');
  });

  it("snaps back to the decision point on Reset", () => {
    const { listeners, board, tick } = harness();
    listeners.click({ target: tick(1) });
    expect(htmlOf(board)).not.toContain('class="replay-arrows"');
    listeners.click({ target: { closest: (sel) => (sel === "[data-focus-reset]" ? {} : null) } });
    expect(htmlOf(board)).toContain('class="replay-arrows"');
    expect(htmlOf(board)).toContain('class="t-good"');
  });
});

it("opens an uncovered game at an early position for the player's side", () => {
  const uncovered = { ...game, departure_ply: null, departure_reason: "no_repertoire_for_color",
    move_san_history: ["e4", "c6", "d4", "d5", "e5", "Bf5", "Nf3", "e6", "Be2", "c5"] };
  expect(replayDecisionPly({ ...uncovered, user_color: "black" })).toBe(7);
  expect(replayDecisionPly({ ...uncovered, user_color: "white" })).toBe(8);
});

describe("move labels", () => {
  it("formats move numbers and ply labels", () => {
    expect(moveNumberLabel(1)).toBe("1.");
    expect(moveNumberLabel(2)).toBe("1…");
    expect(moveNumberLabel(5)).toBe("3.");
    expect(plyMoveLabel(2, ["e4", "c5"])).toBe("1… c5");
  });
});
