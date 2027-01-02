import { afterEach, describe, expect, it, vi } from "vitest";
import { createLibraryNext } from "./library-next.js";

const FEN = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const renderers = { parseFenBoard: () => ({ e4: "P" }), pieceSvg: (piece) => `[${piece}]` };

function setup(upcoming, kind = { due: 1 }, leaving) {
  const buttons = [{ dataset: { repertoireId: "r1", nodeId: "n1" }, addEventListener: (_, fn) => { buttons[0].click = fn; } }];
  const el = { hidden: true, innerHTML: "", querySelectorAll: () => (upcoming.length ? buttons : []) };
  vi.stubGlobal("document", { getElementById: () => el });
  const editRepertoire = vi.fn();
  const next = createLibraryNext({ api: async () => ({ next_session: { ...kind, upcoming } }), playerDayQuery: () => "local_date=2026-01-01&utc_offset=0", editRepertoire, renderers, leaving });
  return { el, next, editRepertoire, buttons };
}
afterEach(() => vi.unstubAllGlobals());

describe("the Library's next positions", () => {
  it("draws the position each card asks and opens that repertoire there", async () => {
    const { el, next, editRepertoire, buttons } = setup([{ repertoire_id: "r1", node_id: "n1", repertoire_name: "My lines", color: "black", fen: FEN, last_move: "e2e4", line: "1.e4" }]);
    await next.load(() => true);
    expect(el.hidden).toBe(false);
    expect(String(el.innerHTML)).toContain('data-repertoire-id="r1" data-node-id="n1"');
    expect(String(el.innerHTML)).toMatch(/King.*<small>1\.e4<\/small>/);
    buttons[0].click();
    expect(editRepertoire).toHaveBeenCalledWith("r1", "n1");
  });

  it("leaves out the start position, and every position once nothing is left to ask", async () => {
    const row = { repertoire_id: "r1", node_id: "n1", repertoire_name: "My lines", color: "white", fen: FEN };
    const start = setup([{ ...row, line: "" }]);
    await start.next.load(() => true);
    expect(start.el.hidden).toBe(true);
    const done = setup([{ ...row, line: "1.e4" }], { polish: 1 });
    await done.next.load(() => true);
    expect(done.el.hidden).toBe(true);
  });

  it("drops the positions of a repertoire being deleted", async () => {
    const row = { repertoire_id: "r1", node_id: "n1", repertoire_name: "x", color: "white", fen: FEN, line: "1.e4" };
    const gone = setup([row], { due: 1 }, (id) => id === "r1");
    await gone.next.load(() => true);
    expect(gone.el.hidden).toBe(true);
    const card = { dataset: { repertoireId: "r1" }, remove: vi.fn() };
    gone.el.querySelectorAll = () => [card];
    gone.el.querySelector = () => null;
    gone.next.keep(() => false);
    expect(card.remove).toHaveBeenCalled();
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
