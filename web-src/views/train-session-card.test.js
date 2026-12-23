import { afterEach, describe, expect, it } from "vitest";

import { createTrainView, distinctTails, lineTail } from "./train.js";
import { asSlices } from "../state/as-slices.fixture.js";

function makeElements() {
  return {
    "train-line-label": { textContent: "" },
    "train-progress-fill": { style: {} },
    "train-progress": { setAttribute() {}, toggleAttribute() {}, style: { setProperty() {} } },
  };
}

function makeView(appState, elements) {
  globalThis.document = {
    getElementById: (id) => elements[id] || null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  return createTrainView({
    ...asSlices(appState),
    boards: {},
    renderSyncChip: () => {},
    setTrainBanner: () => {},
    updateTrainTurnBadge: () => {},
    onStreakRendered: () => {},
  });
}

describe("train session card", () => {
  afterEach(() => { globalThis.document = undefined; });

  it("counts progress in moves: a recall card asks a move already counted", () => {
    const els = makeElements();
    const values = {};
    els["train-progress"] = { setAttribute: (name, value) => { values[name] = value; }, toggleAttribute() {}, style: { setProperty() {} } };
    // Six cards, five moves: the fourth card is the recall of the first one's move.
    // The third card is the third move met; the recall reads as a move met already.
    const queue = ["a", "b", "c", "a", "d", "e"].map((node_id) => ({ kind: "due", targets: [{ node_id }] }));
    const view = makeView({ smart: { queue } }, els);
    view.renderSmartProgress({ total_cards: 6, card_index: 2, kind: "due", targets_total: 1 });
    expect(values).toMatchObject({ "aria-valuemin": "0", "aria-valuemax": "5", "aria-valuenow": "1" });
    expect(els["train-line-label"].textContent).toBe("3 / 5");
    view.renderSmartProgress({ total_cards: 6, card_index: 3, kind: "due", targets_total: 1 });
    expect(els["train-line-label"].textContent).toBe("3 / 5");
    view.renderSmartProgress({ total_cards: 6, card_index: 4, kind: "due", targets_total: 1 });
    expect(els["train-line-label"].textContent).toBe("4 / 5");
    view.renderSmartProgress({ total_cards: 6, card_index: 6, kind: "due", targets_total: 1 });
    expect(values["aria-valuenow"]).toBe("5");
  });

  it("lineTail keeps the move number of a black move", () => {
    expect(lineTail("1.e4 c6 2.d4 d5")).toBe("2.d4 d5");
    expect(lineTail("1.e4 c6 2.d4 d5 3.e5")).toBe("2...d5 3.e5");
    expect(lineTail("5...exd4")).toBe("5...exd4");
    expect(lineTail("")).toBe("");
  });

  it("tells lines that end alike apart by the move where they part", () => {
    expect(distinctTails(["1.e4 c6 2.d4 d5", "1.e4 e6 2.d4 d5", "1.e4 e5 2.Nf3 Nc6", ""]))
      .toEqual(["1...c6 2.d4 d5", "1...e6 2.d4 d5", "2.Nf3 Nc6", ""]);
    // The same position twice (two prepared moves) has nothing to part on.
    expect(distinctTails(["1.e4 e5", "1.e4 e5"])).toEqual(["1.e4 e5", "1.e4 e5"]);
    // One line running on past the other's end.
    expect(distinctTails(["1.d4 d5", "1.d4 d5 2.c4 e6"])).toEqual(["1.d4 d5", "2.c4 e6"]);
  });
});
