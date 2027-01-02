import { describe, it, expect } from "vitest";

import { mapTrainUiSession } from "./train-resume.js";

function smartPayload(overrides = {}) {
  return {
    repertoire_id: "rep-1",
    repertoire_name: "King's Pawn",
    color: "white",
    mixed: true,
    session_id: "sess-9",
    seed: 13,
    mode: "smart",
    total_cards: 3,
    card_index: 0,
    counts: { new: 2, due: 1, weak: 0 },
    health: { trainable: 10 },
    cards: [
      { kind: "new", targets: [{ uci: "e2e4", san: "e4" }] },
      { kind: "due", targets: [{ uci: "g1f3", san: "Nf3" }] },
      { kind: "weak", targets: [{ uci: "d2d4", san: "d4" }] },
    ],
    prompt: { session_id: "sess-9", card_index: 0 },
    ...overrides,
  };
}

describe("mapTrainUiSession", () => {
  it("maps a fresh smart start to index 0 with the payload session id", () => {
    const mapped = mapTrainUiSession(smartPayload(), { fresh: true });
    expect(mapped.sessionId).toBe("sess-9");
    expect(mapped.cardIndex).toBe(0);
    expect(mapped.resumed).toBe(false);
    expect(mapped.queue).toHaveLength(3);
  });

  it("continues an unfinished smart session at the server card_index", () => {
    const payload = smartPayload({ card_index: 2, resumed: true });
    const mapped = mapTrainUiSession(payload, { fresh: false });
    expect(mapped.sessionId).toBe("sess-9");
    expect(mapped.cardIndex).toBe(2);
    expect(mapped.resumed).toBe(true);
    expect(mapped.queue[2].kind).toBe("weak");
  });

  it("continues at the synced move inside a partially completed line", () => {
    const payload = smartPayload({ resumed: true, prompt: { card_index: 0, target_index: 1 } });
    payload.cards[0].targets.push({ uci: "g1f3", san: "Nf3" });
    expect(mapTrainUiSession(payload).targetIndex).toBe(1);
    expect(mapTrainUiSession(payload, { fresh: true }).targetIndex).toBe(0);
  });

  it("fresh still starts new even when the payload still carries a mid-queue index", () => {
    const mapped = mapTrainUiSession(smartPayload({ card_index: 2, resumed: true }), {
      fresh: true,
    });
    expect(mapped.cardIndex).toBe(0);
    expect(mapped.resumed).toBe(false);
  });

  it("drops cards that have no targets so the queue matches what Train can play", () => {
    const mapped = mapTrainUiSession(
      smartPayload({
        cards: [
          { kind: "new", targets: [{ uci: "e2e4" }] },
          { kind: "empty", targets: [] },
        ],
      }),
    );
    expect(mapped.queue).toHaveLength(1);
    expect(mapped.queue[0].kind).toBe("new");
  });

  it("leaves out the cards of a repertoire just deleted here", () => {
    const card = (id) => ({ kind: "due", repertoire_id: id, targets: [{ uci: "e2e4" }, { uci: "d2d4" }] });
    const payload = smartPayload({ cards: [card("a"), card("b"), card("a"), card("b")], card_index: 2, resumed: true, prompt: { card_index: 2, target_index: 1 } });
    const mapped = mapTrainUiSession(payload, { gone: new Set(["a"]) });
    expect(mapped.queue.map((c) => c.repertoire_id)).toEqual(["b", "b"]);
    expect(mapped).toMatchObject({ cardIndex: 1, targetIndex: 0, totalCards: 2, resumed: true });
  });

  it("resumes a rehearsal at its saved smart card", () => {
    const mapped = mapTrainUiSession(smartPayload({
      scope: "rehearse", mixed: false, session_id: "line-4", color: "black", resumed: true, card_index: 1,
    }));
    expect(mapped.sessionId).toBe("line-4");
    expect(mapped.cardIndex).toBe(1);
    expect(mapped.color).toBe("black");
    expect(mapped.resumed).toBe(true);
  });
});
