import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

import { parsePgn, pgnHeaderTags, splitPgnGames, treeToMovetext } from "./analyze-pgn.js";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

const LEAF_KEYS = ["children", "fenAfter", "fenBefore", "moveNumber", "san", "side", "uci"];

function mainlineChain(root) {
  const chain = [];
  let node = root.children[0];
  while (node) {
    chain.push(node);
    node = node.children[0];
  }
  return chain;
}

function mainlineSans(root) {
  return mainlineChain(root).map((n) => n.san);
}

function variationSans(root) {
  const result = [];
  function walk(node) {
    for (const alt of (node.children || []).slice(1)) {
      const seq = [alt.san];
      let cur = alt;
      while (cur.children && cur.children[0]) {
        cur = cur.children[0];
        seq.push(cur.san);
      }
      result.push(seq);
      walk(alt);
    }
    if (node.children && node.children[0]) {
      walk(node.children[0]);
    }
  }
  if (root.children[0]) walk(root.children[0]);
  return result;
}

function treesEquivalent(a, b) {
  expect(mainlineSans(a)).toEqual(mainlineSans(b));
  expect(variationSans(a).sort()).toEqual(variationSans(b).sort());
}

describe("parsePgn", () => {
  it.each(["{intro}", ";intro", '{intro\n[Event "comment only"]\n}'])("extracts headers after introductory comments: %s", intro => {
    const parsed = parsePgn(` \n${intro}\n[Event "x"]\n[White "Alice"]\n\n1. e4 e5 *`);
    expect(parsed.ok).toBe(true);
    expect(parsed.headers).toEqual({ Event: "x", White: "Alice" });
    expect(mainlineSans(parsed.root)).toEqual(["e4", "e5"]);
    expect(treeToMovetext(parsed.root)).toContain(intro);
  });

  it.each(["*", "1-0", "0-1", "1/2-1/2"])("parses a termination marker glued to the last move: %s", result => {
    const parsed = parsePgn(`1. e4 e5${result}`);
    expect(parsed.ok).toBe(true);
    expect(mainlineSans(parsed.root)).toEqual(["e4", "e5"]);
  });

  it.each(["", "not a FEN", "8/8/8/8/8/8/8/8 w - - 0 1"])("rejects invalid FEN headers: %s", (fen) => {
    expect(parsePgn(`[SetUp "1"]\n[FEN "${fen}"]\n\n1. e4 e5 *`)).toEqual({ ok: false, headers: { SetUp: "1", FEN: fen }, error: "Invalid FEN header." });
  });

  it("plays moves from a valid custom starting FEN", () => {
    const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    const parsed = parsePgn(`[SetUp "1"]\n[FEN "${fen}"]\n\n1... e5 2. Nf3 *`);
    expect(parsed.ok).toBe(true);
    expect(parsed.root.children[0].fenBefore).toBe(fen);
    expect(mainlineSans(parsed.root)).toEqual(["e5", "Nf3"]);
  });

  it("refuses header-separated games before interpreting their moves", () => {
    expect(parsePgn('[White "Alice"]\n\n1. e4 e5 *\n\n[White "Carol"]\n\n1. d4 d5 2. c4 *'))
      .toEqual({ ok: false, multiple: true, error: "Multiple games found." });
  });

  it("ignores header-like text inside comments", () => {
    expect(parsePgn('1. e4 {\n[Event "not a game"]\n} e5 *').ok).toBe(true);
  });

  it("preserves header-like text as a comment, not a game header", () => {
    const parsed = parsePgn('1. e4 {\n[Event "not a game"]\n} e5 *');
    expect(parsed.headers).toEqual({});
    expect(treeToMovetext(parsed.root)).toContain('{\n[Event "not a game"]\n}');
  });

  it.each(["", "1. Qh9", "1. d4 {Other game} d5"]) ("does not attach annotations from an absent, rejected or different source: %s", source => {
    const root = parsePgn("1. e4 e5").root;
    expect(treeToMovetext(root, source)).toBe("1. e4 e5");
  });
  it("parses a simple mainline with correct node fields", () => {
    const { ok, root } = parsePgn("1. e4 e5 2. Nf3 Nc6");
    expect(ok).toBe(true);

    const chain = mainlineChain(root);
    expect(chain).toHaveLength(4);
    expect(chain.map((n) => n.san)).toEqual(["e4", "e5", "Nf3", "Nc6"]);

    expect(chain[0].uci).toBe("e2e4");
    expect(chain[0].side).toBe("white");
    expect(chain[0].moveNumber).toBe(1);
    expect(chain[0].fenBefore).toBe(START);
    expect(chain[0].fenAfter).toContain(" b ");

    expect(chain[1].uci).toBe("e7e5");
    expect(chain[1].side).toBe("black");
    expect(chain[1].moveNumber).toBe(1);

    expect(chain[2].uci).toBe("g1f3");
    expect(chain[2].side).toBe("white");
    expect(chain[2].moveNumber).toBe(2);

    expect(chain[3].uci).toBe("b8c6");
    expect(chain[3].side).toBe("black");
    expect(chain[3].children).toEqual([]);
  });

  it("parses headers and ignores the result token", () => {
    const pgn = `[Event "Test"]
[White "Magnus"]
[Black "Hikaru"]
[Result "1-0"]

1. d4 d5 2. c4 1-0`;
    const { ok, root, headers } = parsePgn(pgn);
    expect(ok).toBe(true);
    expect(headers).toEqual({
      Event: "Test",
      White: "Magnus",
      Black: "Hikaru",
      Result: "1-0",
    });
    expect(mainlineSans(root)).toEqual(["d4", "d5", "c4"]);
  });

  it("parses a variation as a sibling of the mainline move", () => {
    const { ok, root } = parsePgn("1. e4 e5 (1... c5 2. Nf3) 2. Nf3 Nc6");
    expect(ok).toBe(true);

    const e4 = root.children[0];
    expect(e4.san).toBe("e4");
    expect(e4.children.map((n) => n.san)).toEqual(["e5", "c5"]);

    const c5 = e4.children[1];
    expect(c5.children[0].san).toBe("Nf3");
    expect(mainlineSans(root)).toEqual(["e4", "e5", "Nf3", "Nc6"]);
  });

  it("parses nested variations", () => {
    const pgn = "1. e4 e5 (1... c5 2. Nf3 (2. Bc4) 2... Nc6) 2. Nf3";
    const { ok, root } = parsePgn(pgn);
    expect(ok).toBe(true);

    const e4 = root.children[0];
    const e5 = e4.children[0];
    const c5 = e4.children[1];
    const nf3InVar = c5.children[0];

    expect(e5.san).toBe("e5");
    expect(c5.san).toBe("c5");
    expect(c5.children.map((n) => n.san)).toEqual(["Nf3", "Bc4"]);
    expect(nf3InVar.san).toBe("Nf3");
    expect(nf3InVar.children.map((n) => n.san)).toEqual(["Nc6"]);

    expect(mainlineSans(root)).toEqual(["e4", "e5", "Nf3"]);
    expect(variationSans(root)).toEqual(
      expect.arrayContaining([["c5", "Nf3", "Nc6"], ["Bc4"]]),
    );
  });

  it("strips comments, line comments, and NAGs without affecting moves", () => {
    const pgn = `1. e4 { king pawn } e5 ; Sicilian declined
$1 2. Nf3 $15 Nc6`;
    const { ok, root } = parsePgn(pgn);
    expect(ok).toBe(true);
    expect(mainlineSans(root)).toEqual(["e4", "e5", "Nf3", "Nc6"]);
  });

  it.each([
    "1. e4{king pawn}e5 2. Nf3 Nc6 *",
    "1. e4{}{}e5 2. Nf3 Nc6 *",
    "1. e4;king pawn\ne5 2. Nf3 Nc6 *",
    "1. e4{clock 0:05; eval +0.2}e5 2. Nf3 Nc6 *",
  ])("keeps comment boundaries between adjacent moves: %s", (pgn) => {
    const { ok, root } = parsePgn(pgn);
    expect(ok).toBe(true);
    expect(mainlineSans(root)).toEqual(["e4", "e5", "Nf3", "Nc6"]);
    expect(mainlineChain(root).at(-1).fenAfter).toBe(
      mainlineChain(parsePgn("1. e4 e5 2. Nf3 Nc6 *").root).at(-1).fenAfter,
    );
  });

  it("preserves semicolons inside brace comments", () => {
    const pgn = "1. e4 { clock 0:05; eval +0.2 } e5";
    const { ok, root } = parsePgn(pgn);
    expect(ok).toBe(true);
    expect(mainlineSans(root)).toEqual(["e4", "e5"]);
  });

  it("parses promotions with correct uci and san", () => {
    const pgn = "1. a4 h5 2. a5 h4 3. a6 h3 4. axb7 hxg2 5. bxa8=Q";
    const { ok, root } = parsePgn(pgn);
    expect(ok).toBe(true);

    const chain = mainlineChain(root);
    const promo = chain[chain.length - 1];
    expect(promo.san).toBe("bxa8=Q");
    expect(promo.uci).toBe("b7a8q");
  });

  it("parses FEN-only PGN (no moves)", () => {
    const pgn =
      '[FEN "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1"]';
    const { ok, root, headers } = parsePgn(pgn);
    expect(ok).toBe(true);
    expect(root.children).toHaveLength(0);
    expect(headers.FEN).toBe(
      "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1"
    );
  });

  it("returns an empty tree for empty or whitespace input", () => {
    for (const input of ["", "   ", "\n\n"]) {
      const result = parsePgn(input);
      expect(result).toEqual({
        ok: true,
        root: { san: null, children: [] },
        cut: [],
        headers: {},
      });
    }
  });

  it("returns ok:false for an illegal move", () => {
    const result = parsePgn("1. e4 e5 2. Ke2 Ke7 3. Qz9");
    expect(result.ok).toBe(false);
    expect(result.error).toEqual(expect.any(String));
  });

  it("returns ok:false for unmatched opening parenthesis", () => {
    const result = parsePgn("1. e4 e5 (1... c5");
    expect(result.ok).toBe(false);
    expect(result.error).toBe("Unmatched opening parenthesis");
  });

  it("returns ok:false for unmatched closing parenthesis", () => {
    const result = parsePgn("1. e4 e5 2. Nf3)");
    expect(result.ok).toBe(false);
    expect(result.error).toBe("Unmatched closing parenthesis");
  });

  it("returned nodes contain only documented fields", () => {
    const { root } = parsePgn("1. e4 e5 2. Nf3");
    const leaf = mainlineChain(root)[1];
    const internal = mainlineChain(root)[0];
    expect(Object.keys(leaf).sort()).toEqual(LEAF_KEYS);
    expect(Object.keys(internal).sort()).toEqual(LEAF_KEYS);
    expect(leaf._parent).toBeUndefined();
    expect(internal._parent).toBeUndefined();
  });
});

describe("treeToMovetext", () => {
  it("serializes the e4/e5/(c5)/Nf3 variation tree", () => {
    const { root } = parsePgn("1. e4 e5 (1... c5) 2. Nf3");
    expect(treeToMovetext(root)).toBe("1. e4 e5 (1... c5) 2. Nf3");
  });

  it("returns empty string for an empty root", () => {
    expect(treeToMovetext({ san: null, children: [] })).toBe("");
  });

  it("reads each source's own annotations when the source changes between calls", () => {
    const tree = () => parsePgn("1. e4 e5 2. Nf3").root;
    const first = "1. e4 {first} e5 2. Nf3";
    const second = "1. e4 e5 {second} 2. Nf3 $1";
    expect(treeToMovetext(tree(), first)).toBe("1. e4 {first} e5 2. Nf3");
    expect(treeToMovetext(tree(), first)).toBe("1. e4 {first} e5 2. Nf3");
    expect(treeToMovetext(tree(), second)).toBe("1. e4 e5 {second} 2. Nf3 $1");
    expect(treeToMovetext(tree(), first)).toBe("1. e4 {first} e5 2. Nf3");
    expect(treeToMovetext(tree(), "1. Qh9")).toBe("1. e4 e5 2. Nf3");
  });

  it("leaves the shared source tree unchanged for the next call", () => {
    const source = "1. e4 {note} e5 (1... c5) 2. Nf3";
    const withBranch = parsePgn("1. e4 e5 (1... c5) (1... e6) 2. Nf3").root;
    expect(treeToMovetext(withBranch, source)).toBe("1. e4 {note} e5 (1... c5) (1... e6) 2. Nf3");
    expect(treeToMovetext(parsePgn("1. e4 e5 2. Nf3").root, source)).toBe("1. e4 {note} e5 2. Nf3");
  });
});

describe("round-trip", () => {
  const games = [
    "1. e4 e5 2. Nf3 Nc6 3. Bb5",
    "1. d4 d5 2. c4 e6 3. Nc3",
    "1. e4 e5 (1... c5 2. Nf3) 2. Nf3 Nc6",
    "1. e4 e5 (1... c5 2. Nf3 (2. Bc4) 2... Nc6) 2. Nf3",
    `[Event "R"]
1. e4 { comment } e5 ; line
(1... c5) 2. Nf3 $1 *`,
  ];

  for (const [i, pgn] of games.entries()) {
    it(`parse → serialize → parse preserves structure (game ${i + 1})`, () => {
      const first = parsePgn(pgn);
      expect(first.ok).toBe(true);

      const movetext = treeToMovetext(first.root);
      const second = parsePgn(movetext);
      expect(second.ok).toBe(true);

      treesEquivalent(first.root, second.root);
    });
  }
});

it("isolates an unclosed variation and reads escaped tags without splitting comments", () => {
  const text = '[Event "Broken"]\n\n1. e4 (1. d4 *\n\n[Event "Round \\"A\\""]\n\n1. d4 {\n[Event "Not a game"]\n} d5 *';
  const games = splitPgnGames(text);
  expect(games).toHaveLength(2);
  expect(parsePgn(games[0]).ok).toBe(false);
  expect(parsePgn(games[1])).toMatchObject({ ok: true, headers: { Event: 'Round "A"' } });
  expect(pgnHeaderTags(games[1])).toEqual({ Event: 'Round "A"' });
});

// A line as UCI moves, their NAGs, and its variations in parentheses.
const NAGS = { "!": 1, "?": 2, "!!": 3, "??": 4, "!?": 5, "?!": 6 };
function tree(parent) {
  const out = [];
  for (let node = parent; node.children.length; node = node.children[0]) {
    const [main, ...sides] = node.children;
    out.push(main.uci + (main.annotations || []).filter((note) => /^[$!?]/.test(note))
      .map((note) => (note.startsWith("$") ? note : `$${NAGS[note]}`)).join(""));
    for (const side of sides) out.push(`(${tree({ children: [side] })})`);
  }
  return out.join(" ");
}

describe("the PGN rules shared with the server", () => {
  // tests/test_board_pgn.py runs the same cases through the server's reader.
  const cases = JSON.parse(readFileSync(new URL("../tests/fixtures/pgn_cases.json", import.meta.url), "utf8"));
  it.each(cases)("$name", ({ pgn, tree: expected, cut, error }) => {
    const parsed = parsePgn(pgn);
    if (error) expect(parsed).toMatchObject({ ok: false, error });
    else expect({ ...parsed, tree: parsed.ok && tree(parsed.root) }).toMatchObject({ ok: true, tree: expected, cut });
  });

  it("keeps the text around a result with its own game", () => {
    const games = splitPgnGames('{ intro }\n[Event "a"]\n\n1. e4 1-0 { resigned }\n\n[Event "b"]\n\n1. d4 ½');
    expect(games.map((game) => pgnHeaderTags(game).Event)).toEqual(["a", "b"]);
    expect(games[0]).toContain("intro");
    expect(games[0]).toContain("resigned");
  });
});

it("keeps the moves read before the one that cannot be played", () => {
  const parsed = parsePgn("1. e4 e5 2. Nf3 Ke4 3. d4");
  expect(parsed).toMatchObject({ ok: false, error: "Illegal move 2... Ke4" });
  const line = [];
  for (let node = parsed.root.children[0]; node; node = node.children[0]) line.push(node.san);
  expect(line).toEqual(["e4", "e5", "Nf3"]);
});
