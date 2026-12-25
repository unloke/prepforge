import { describe, expect, it } from "vitest";

import { aggregateReplayHotspots } from "./replay-hotspots.js";

function game(extra = {}) {
  return {
    lichess_id: "g1",
    result: "0-1",
    user_color: "black",
    departure_ply: 4,
    departure_move_uci: "d7d5",
    departure_reason: "user_left_preparation",
    repertoire_id: "rep-1",
    repertoire_name: "Caro-Kann",
    move_san_history: ["e4", "c6", "Nf3", "d5"],
    expected_move_uci: "e7e6",
    expected_move_san: "e6",
    expected_node_id: "n3",
    last_matched_node_id: "n2",
    ...extra,
  };
}

describe("aggregateReplayHotspots", () => {
  it("ignores games that stayed in prep or had no repertoire", () => {
    const stayed = game({ departure_reason: "game_stayed_in_preparation" });
    const none = game({ departure_reason: "no_repertoire" });
    expect(aggregateReplayHotspots([stayed, none, game({ departure_reason: "line_ended" })])).toEqual([]);
    expect(aggregateReplayHotspots([])).toEqual([]);
  });

  it("groups identical departure points across games and scores them", () => {
    const a = game({ lichess_id: "a", result: "0-1" }); // black wins → user win
    const b = game({ lichess_id: "b", result: "1-0" }); // user black → loss
    const c = game({ lichess_id: "c", result: "1/2-1/2" });
    const [hotspot] = aggregateReplayHotspots([a, b, c]);
    expect(hotspot.count).toBe(3);
    expect(hotspot.wins).toBe(1);
    expect(hotspot.losses).toBe(1);
    expect(hotspot.draws).toBe(1);
    expect(hotspot.scorePct).toBe(50); // (1 + 0.5) / 3
    expect(hotspot.kind).toBe("user-error");
    expect(hotspot.repertoire_id).toBe("rep-1");
    expect(hotspot.repertoire_name).toBe("Caro-Kann");
    expect(hotspot.user_color).toBe("black");
    expect(hotspot.departure_ply).toBe(4);
    expect(hotspot.departure_move_uci).toBe("d7d5");
    expect(hotspot.departure_san).toBe("d5");
    expect(hotspot.expected_move_uci).toBe("e7e6");
    expect(hotspot.expected_move_san).toBe("e6");
    expect(hotspot.expected_node_id).toBe("n3");
    expect(hotspot.last_matched_node_id).toBe("n2");
    expect(hotspot.sampleGame.lichess_id).toBe("a");
    expect(hotspot.sampleIndex).toBe(0);
    expect(hotspot.entries.map((entry) => entry.index)).toEqual([0, 1, 2]);
    expect(hotspot.entries[1].game.lichess_id).toBe("b");
  });

  it("groups own mistakes by expected move and opponent departures by played move", () => {
    const base = game();
    const otherMove = game({ lichess_id: "m", departure_move_uci: "c6c5" });
    const otherPosition = game({ lichess_id: "n", move_san_history: ["e4", "c6", "d4", "d5"] });
    const otherKind = game({ lichess_id: "k", departure_reason: "opponent_unprepared_branch" });
    const otherRep = game({ lichess_id: "r", repertoire_id: "rep-2" });
    const otherOpponentMove = { ...otherKind, departure_move_uci: "e7e6" };
    const hotspots = aggregateReplayHotspots([base, otherMove, otherPosition, otherKind, otherOpponentMove, otherRep]);
    expect(hotspots).toHaveLength(5);
    expect(hotspots[0].entries.map(({ game: entry }) => entry.lichess_id)).toEqual(["g1", "m"]);
  });

  it("merges transpositions through separate repertoire nodes", () => {
    const a = game({ departure_ply: 5, expected_move_uci: "c2c4", last_matched_node_id: "a",
      move_san_history: ["Nf3", "d5", "d4", "Nf6", "e3"] });
    const b = game({ departure_ply: 5, expected_move_uci: "c2c4", last_matched_node_id: "b",
      move_san_history: ["d4", "Nf6", "Nf3", "d5", "c3"] });
    expect(aggregateReplayHotspots([a, b]).map((group) => group.count)).toEqual([2]);
  });

  it("falls back to departure ply when the position and node are unavailable", () => {
    const a = game({ last_matched_node_id: null, departure_move_uci: null });
    const b = game({ last_matched_node_id: null, departure_move_uci: null });
    expect(aggregateReplayHotspots([a, b])).toHaveLength(1);
    const c = game({ last_matched_node_id: null, departure_move_uci: null, departure_ply: 6 });
    expect(aggregateReplayHotspots([a, c])).toHaveLength(2);
  });

  it("sorts by count, then user errors before opponent departures, then worst score first", () => {
    const solo = game({ lichess_id: "solo", expected_move_uci: "c6c5" });
    const pairA = game({ lichess_id: "pa1" });
    const pairB = game({ lichess_id: "pa2" });
    const oppPairA = game({ lichess_id: "op1", departure_reason: "opponent_unprepared_branch", result: "1-0" });
    const oppPairB = game({ lichess_id: "op2", departure_reason: "opponent_unprepared_branch", result: "1-0" });
    const hotspots = aggregateReplayHotspots([solo, oppPairA, pairA, oppPairB, pairB]);
    expect(hotspots.map((h) => h.kind)).toEqual(["user-error", "left-prep", "user-error"]);
    expect(hotspots[0].count).toBe(2);
    expect(hotspots[2].count).toBe(1);
    // Same count and kind: the worse score comes first.
    const worse = game({ lichess_id: "w1", expected_move_uci: "e7e5", result: "1-0" }); // loss for black user
    const better = game({ lichess_id: "b1", expected_move_uci: "g8f6", result: "0-1" }); // win
    const sorted = aggregateReplayHotspots([better, worse]);
    expect(sorted[0].scorePct).toBeLessThan(sorted[1].scorePct);
    expect(sorted[0].sampleGame.lichess_id).toBe("w1");
  });

  it("resolves results from the user's own colour", () => {
    const whiteWin = game({ user_color: "white", result: "1-0" });
    const [hotspot] = aggregateReplayHotspots([whiteWin]);
    expect(hotspot.wins).toBe(1);
    expect(hotspot.scorePct).toBe(100);
    const whiteLoss = game({ user_color: "white", result: "0-1" });
    expect(aggregateReplayHotspots([whiteLoss])[0].losses).toBe(1);
  });
});

it("counts results per normalized player even for the same position", () => {
  const spots = aggregateReplayHotspots([game({ source_account: "Mine" }),
    game({ source_account: " mine ", lichess_id: "g2" }),
    game({ source_account: "Guest", result: "1-0" })]);
  expect(spots).toMatchObject([{ source: "Mine", wins: 2, count: 2 }, { source: "Guest", losses: 1, count: 1 }]);
});

it("counts unfinished departures without awarding half a point", () => {
  const pending = game({ result: "*" });
  expect(aggregateReplayHotspots([pending])[0]).toMatchObject({ count: 1, draws: 0, finished: 0, scorePct: null });
  expect(aggregateReplayHotspots([pending, game(), game({ result: "1/2-1/2" })])[0])
    .toMatchObject({ count: 3, draws: 1, wins: 1, finished: 2, scorePct: 75 });
});
