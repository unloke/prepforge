import { afterEach, describe, expect, it, vi } from "vitest";
import { Chess } from "chess.js";
import { prepKey } from "./prep-match.js";
import { createBookActions } from "./analyze-book.js";
import { asSlices } from "./state/as-slices.fixture.js";

afterEach(() => vi.unstubAllGlobals());

function repertoire(color, sans) {
  const chess = new Chess(), children = new Map(), kids = new Map();
  let parent = "root";
  for (const san of sans) {
    const move = chess.move(san);
    const node = { id: `${color}-${chess.history().length}`, san, uci: move.lan };
    children.set(`${parent}|${move.lan}`, node);
    kids.set(parent, [node]);
    parent = node.id;
  }
  return { id: color, name: `${color} prep`, color, rootFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", rootId: "root", children, kids };
}

function harness(side, sans, reps, deps = {}) {
  const button = { addEventListener: vi.fn() };
  const el = { hidden: true, innerHTML: "", querySelector: () => button };
  vi.stubGlobal("document", { getElementById: () => el });
  const chess = new Chess(), byId = new Map();
  let node = { id: "root", fenAfter: chess.fen() };
  for (const san of sans) {
    const fenBefore = chess.fen(), move = chess.move(san);
    node = { id: `ply-${chess.history().length}`, parent: node, san, uci: move.lan,
      side: move.color === "w" ? "white" : "black", fenBefore };
    byId.set(node.id, node);
  }
  const buildBookline = vi.fn(() => "Departure");
  const appState = { signedIn: true, analysisCurrentNodeId: node.id, analysisTree: { byId, root: { fenAfter: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1" } } };
  const actions = createBookActions({
    bookState: { loaded: true, reps }, ...asSlices(appState), analysisSelfSide: () => side,
    loadCoach: async () => ({ buildBookline }),
    ...deps,
  });
  return { ...actions, ...asSlices(appState), appState, buildBookline, el, button };
}

describe("Analyze repertoire ownership", () => {
  it("loads the book in one slim read, keeps only playable moves, and names the book move from the position", async () => {
    const bookState = { loaded: false };
    const c4 = { id: "c4", parent_id: "root", uci: "c2c4", depth: 1, is_enabled: true, is_mainline: false };
    const d4 = { id: "d4", parent_id: "root", uci: "d2d4", depth: 1, is_enabled: true, is_mainline: true };
    const api = vi.fn().mockResolvedValueOnce({ repertoires: [
      { id: "white", name: "white prep", color: "white", root_fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", nodes: [
        { id: "root", parent_id: null, uci: null, depth: 0, is_enabled: true, is_mainline: true },
        c4, d4, { id: "e4", parent_id: "root", uci: "e2e4", depth: 1, is_enabled: false, is_mainline: false },
      ] },
      { id: "gone", name: "deleting", color: "white", nodes: [{ id: "g-root", parent_id: null }] },
    ] });
    const h = harness("white", ["e4"], [], { bookState, api, currentOwnerId: () => "user" });
    h.appState.pendingRepDeletes = new Set(["gone"]);

    await h.updateBookline();

    expect(api.mock.calls.map(([url]) => url)).toEqual(["/api/analyze/book"]);
    expect(bookState.reps.map((rep) => rep.id)).toEqual(["white"]);
    const [rep] = bookState.reps;
    expect([...rep.children.keys()]).toEqual(["root|c2c4", "root|d2d4"]);
    expect(rep.kids.get("root")).toContain(rep.children.get("root|c2c4"));
    expect(rep.children.get("root|d2d4")).toStrictEqual({ id: "d4", uci: "d2d4", is_mainline: true });
    expect(h.buildBookline).toHaveBeenCalledWith(expect.objectContaining({ kind: "user", expectedSan: "d4" }));
  });

  it("shows a white player's departure even when the black repertoire contains that move", async () => {
    const h = harness("white", ["e4", "e5", "Bc4"], [
      repertoire("white", ["e4", "e5", "Nf3"]),
      repertoire("black", ["e4", "e5", "Bc4"]),
    ]);
    await h.updateBookline();
    expect(h.buildBookline).toHaveBeenCalledWith(expect.objectContaining({ kind: "user", repName: "white prep", expectedSan: "Nf3" }));
    expect(h.el.hidden).toBe(false);
  });

  it("shows a black player's departure even when the white repertoire contains that move", async () => {
    const h = harness("black", ["e4", "c5"], [
      repertoire("white", ["e4", "c5"]),
      repertoire("black", ["e4", "e5"]),
    ]);
    await h.updateBookline();
    expect(h.buildBookline).toHaveBeenCalledWith(expect.objectContaining({ kind: "user", repName: "black prep", expectedSan: "e5" }));
  });

  it("uses the user's book for an opponent novelty, rather than the mover's book", async () => {
    const editRepertoire = vi.fn(), rememberHandoff = vi.fn(), postJson = vi.fn();
    const h = harness("white", ["e4", "c5"], [
      repertoire("black", ["e4", "e5"]),
      repertoire("white", ["e4", "e6"]),
    ], { editRepertoire, rememberHandoff, postJson });
    await h.updateBookline();
    expect(String(h.el.innerHTML)).toContain("Open repertoire");
    h.button.addEventListener.mock.calls.find(([name]) => name === "click")[1]();
    expect(editRepertoire).toHaveBeenCalledWith("white", "white-1");
    expect(rememberHandoff).toHaveBeenCalledWith(expect.objectContaining({ lineUcis: ["e2e4", "c7c5"] }));
    expect(postJson).not.toHaveBeenCalled();
    expect(h.buildBookline).toHaveBeenCalledWith(expect.objectContaining({ kind: "opponent", repName: "white prep" }));
  });

  it("does not attribute a position found only in the opposite-color book", async () => {
    const h = harness("white", ["e4", "c5"], [
      repertoire("white", ["d4", "d5"]), repertoire("black", ["e4", "e5"]),
    ]);
    await h.updateBookline();
    expect(h.buildBookline).not.toHaveBeenCalled();
    expect(h.el.hidden).toBe(true);
  });

  it("compares both colors only when the player is unknown", async () => {
    const h = harness(null, ["e4", "c5"], [
      repertoire("white", ["e4", "e5"]), repertoire("black", ["e4", "c5"]),
    ]);
    await h.updateBookline();
    expect(h.buildBookline).not.toHaveBeenCalled();
    expect(h.el.hidden).toBe(true);
  });

  it("prefers a tied prepared book over an exhausted one", async () => {
    const h = harness("white", ["e4", "e5", "Bc4"], [
      repertoire("white", ["e4", "e5"]),
      repertoire("white", ["e4", "e5", "Nf3"]),
    ]);
    await h.updateBookline();
    expect(h.buildBookline).toHaveBeenCalledWith(expect.objectContaining({ kind: "user", expectedSan: "Nf3" }));
  });

  it("ignores a book whose root position is not the game's root", async () => {
    const wrongRoot = { ...repertoire("white", ["e4", "e5"]), rootFen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1" };
    const h = harness("white", ["e4", "e5", "Bc4"], [wrongRoot]);
    await h.updateBookline();
    expect(h.buildBookline).not.toHaveBeenCalled();
    expect(h.el.hidden).toBe(true);
  });

  it("hides a previous note when there are no books for the identified side", async () => {
    const h = harness("black", ["e4", "c5"], [repertoire("white", ["e4", "e5"])]);
    h.el.hidden = false;
    h.el.innerHTML = "Previous departure";
    await h.updateBookline();
    expect(h.buildBookline).not.toHaveBeenCalled();
    expect(h.el).toMatchObject({ hidden: true, innerHTML: "" });
  });
});

it("suppresses an early coach miss when the played line rejoins the book", async () => {
  const h = harness("white", ["d4", "d5", "Nf3", "Nf6", "e3"], [repertoire("white", ["Nf3", "Nf6", "d4", "d5", "c4"])]);
  const nodes = [...h.analysisState.analysisTree.byId.values()];
  for (const node of nodes) { node.isMainline = true; node.parent.children = [node]; }
  h.analysisState.analysisCurrentNodeId = nodes[0].id;
  await h.updateBookline();
  expect(h.buildBookline).not.toHaveBeenCalled();
  h.analysisState.analysisCurrentNodeId = nodes.at(-1).id;
  await h.updateBookline();
  expect(h.buildBookline).toHaveBeenCalledWith(expect.objectContaining({ ply: 5, expectedSan: "c4" }));
});

it("retries a failed read and caches a successful empty book", async () => {
  const api = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ repertoires: [] });
  const bookState = { loaded: false, reps: [] };
  const h = harness("white", [], [], { api, bookState, currentOwnerId: () => "owner" });
  h.appState.pendingRepDeletes = new Set();
  await h.ensureBookLoaded();
  expect(bookState.loaded).toBe(false);
  await h.ensureBookLoaded();
  await h.ensureBookLoaded();
  expect(bookState.loaded).toBe(true);
  expect(api).toHaveBeenCalledTimes(2);
});

it("matches legal en passant rights, castling and turn independently of clocks", () => {
  const board = new Chess();
  board.move("e4");
  expect(prepKey(board.fen().replace(" - 0 1", " e3 8 12"))).toBe(prepKey(board.fen()));
  for (const san of ["a6", "e5", "d5"]) board.move(san);
  const key = prepKey(board.fen());
  expect(key).toContain(" d6");
  expect(prepKey(board.fen().replace(" d6 ", " - "))).not.toBe(key);
  expect(prepKey(board.fen().replace(" KQkq ", " Kk "))).not.toBe(key);
  expect(prepKey(new Chess().fen().replace(" w ", " b "))).not.toBe(prepKey(new Chess().fen()));
});
