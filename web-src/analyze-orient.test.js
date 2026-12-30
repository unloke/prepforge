import { describe, expect, it } from "vitest";
import { pgnHeaderTags } from "./analyze-pgn.js";
import { isReviewedMove, pgnPlayers, selfSide, sideIsOpen, taggedSide, withSide } from "./analyze-orient.js";

describe("selfSide", () => {
  it("picks the side that matches a linked identity, case-insensitively", () => {
    expect(selfSide("shutnik10", "Anonymousub", ["anonymousub"])).toBe("black");
    expect(selfSide("Anonymousub", "shutnik10", ["anonymousub"])).toBe("white");
  });

  it("matches any of several linked identities", () => {
    expect(selfSide("rival", "alt_account", ["main", "alt_account"])).toBe("black");
  });

  it("leaves the board alone when neither or both sides are Self", () => {
    expect(selfSide("a", "b", ["c"])).toBeNull();
    expect(selfSide("me", "me", ["me"])).toBeNull();
    expect(selfSide("", "", ["me"])).toBeNull();
    expect(selfSide("a", "b", [])).toBeNull();
  });
});

describe("the side a turned board gives the reader", () => {
  const game = '[White "Opponent"]\n[Black "Me"]\n\n1. e4 c5 *';

  it("is kept in the game's own tags and replaced when the board turns again", () => {
    const black = withSide(game, "black");
    expect(black).toBe('[White "Opponent"]\n[Black "Me"]\n[PrepForgeSide "black"]\n\n1. e4 c5 *');
    expect(taggedSide(pgnHeaderTags(black))).toBe("black");
    expect(withSide(black, "white")).toBe(game.replace("\n\n", '\n[PrepForgeSide "white"]\n\n'));
    expect(withSide(game.replaceAll("\n", "\r\n"), "black")).toContain('[PrepForgeSide "black"]');
  });

  it("is only taken from a game between named players", () => {
    expect(sideIsOpen({ White: "Opponent", Black: "?" })).toBe(true);
    expect(sideIsOpen({})).toBe(false);
    expect(sideIsOpen({ White: "?", Black: "?" })).toBe(false);
    expect(sideIsOpen({ Event: "Scout: rival", White: "You", Black: "rival" })).toBe(false);
  });
});

describe("pgnPlayers", () => {
  it("reads the White and Black tags", () => {
    const pgn = '[Event "Rated blitz"]\n[White "shutnik10"]\n[Black "Anonymousub"]\n\n1. Nf3 c5 *';
    expect(pgnPlayers(pgn)).toEqual({ white: "shutnik10", black: "Anonymousub" });
  });

  it("returns empty names for bare movetext", () => {
    expect(pgnPlayers("1. e4 e5 *")).toEqual({ white: "", black: "" });
  });
});

describe("isReviewedMove (Engine review)", () => {
  it("grades only the user's own mainline moves on a game they played as Black", () => {
    // UX walkthrough P1-6: the user played Black; 14. a3 was the opponent's move.
    expect(isReviewedMove({ mover: "white", selfSide: "black", mainline: true })).toBe(false);
    expect(isReviewedMove({ mover: "black", selfSide: "black", mainline: true })).toBe(true);
  });

  it("reviews every move when Self is unknown or the move is a free variation", () => {
    expect(isReviewedMove({ mover: "white", selfSide: null, mainline: true })).toBe(true);
    expect(isReviewedMove({ mover: "white", selfSide: "black", mainline: false })).toBe(true);
  });
});
