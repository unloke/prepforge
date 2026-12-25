import { afterEach, describe, expect, it, vi } from "vitest";
import { createLibraryNext } from "./library-next.js";

const FEN = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const renderers = { parseFenBoard: () => ({ e4: "P" }), pieceSvg: (piece) => `[${piece}]` };

function setup(upcoming) {
  const buttons = [{ dataset: { repertoireId: "r1" }, addEventListener: (_, fn) => { buttons[0].click = fn; } }];
  const el = { hidden: true, innerHTML: "", querySelectorAll: () => (upcoming.length ? buttons : []) };
  vi.stubGlobal("document", { getElementById: () => el });
  const openTrain = vi.fn();
  const next = createLibraryNext({ api: async () => ({ next_session: { upcoming } }), localDateString: () => "2026-01-01", openTrain, renderers });
  return { el, next, openTrain, buttons };
}
afterEach(() => vi.unstubAllGlobals());

describe("the Library's next positions", () => {
  it("draws the position each card asks and starts that repertoire's round", async () => {
    const { el, next, openTrain, buttons } = setup([{ repertoire_id: "r1", repertoire_name: "My lines", color: "black", fen: FEN, last_move: "e2e4" }]);
    await next.load(() => true);
    expect(el.hidden).toBe(false);
    expect(String(el.innerHTML)).toContain('data-repertoire-id="r1"');
    expect(String(el.innerHTML)).toContain("King");
    buttons[0].click();
    expect(openTrain).toHaveBeenCalledWith({ mode: "smart", repertoireId: "r1" });
  });

  it("takes no room when nothing is due, and ignores a reply for another account", async () => {
    const empty = setup([]);
    await empty.next.load(() => true);
    expect(empty.el.hidden).toBe(true);
    const late = setup([{ repertoire_id: "r1", repertoire_name: "x", color: "white", fen: FEN }]);
    await late.next.load(() => false);
    expect(late.el.hidden).toBe(true);
  });
});
