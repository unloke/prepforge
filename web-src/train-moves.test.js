import { expect, it } from "vitest";
import { sessionMoves } from "./train-moves.js";
import { restoreSmartSession } from "./train-session-memo.js";
import { requeueMissedTarget } from "./train-retry.js";

const [a, b, c, d] = ["e4", "Nf3", "Bb5", "Ba4"].map(san => ({ san, node_id: san }));

it("counts reached and finished moves inside a line, ignoring spacers and repeat visits", () => {
  const q = [{ targets: [a] }, { targets: [b, c, d] }];
  for (let i = 0; i < 3; i++) {
    expect(sessionMoves(q, 1, i)).toEqual({ done: i + 1, at: i + 2, total: 4 });
  }
  q.push({ retry: true, spacer: true, targets: [a] }, { retry: true, targets: [c] });
  expect(sessionMoves(q, 2, 0)).toEqual({ done: 3, at: 4, total: 4 });
  expect(sessionMoves(q, 4, 0)).toEqual({ done: 4, at: 4, total: 4 });
});

it("restores missed moves and stage progression on a new device, excluding spacers", () => {
  const smart = { cardIndex: 2, counts: {}, queue: [
    { targets: [a, b] }, { retry: true, spacer: true, targets: [a] },
    { encoded: "due:r:Nf3:relearn", kind: "due", retry: true, stage: 1, stages: 2, targets: [b] },
  ] };
  restoreSmartSession("u", { ...smart, resumed: true }, smart);
  expect(smart.missedNodeIds).toEqual(["Nf3"]);
  expect(smart.missedItems[0].san).toBe("Nf3");
  expect(requeueMissedTarget(smart, b, { stageAdvance: true }).added).toBe(true);
  expect(smart.queue.at(-1).encoded).toBe("due:r:Nf3:confirm");
});

it("keeps demonstrated moves pending until their recall is graded", () => {
  const q = [{ kind: "new", targets: [a, b] }];
  expect(sessionMoves(q, 0, 1)).toEqual({ at: 2, done: 0, total: 2 });
  q.push({ kind: "due", targets: [a, b] });
  expect(sessionMoves(q, 1, 0)).toEqual({ at: 2, done: 0, total: 2 });
  expect(sessionMoves(q, 1, 1)).toEqual({ at: 2, done: 1, total: 2 });
});
