import { expect, it } from "vitest";

import { createLichessQueue } from "./lichess-queue.js";

it("runs one read at a time, and waiting short reads before a long one", async () => {
  const queue = createLichessQueue();
  const order = [];
  let active = 0;
  const read = (name) => async () => {
    active += 1;
    expect(active).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 1));
    active -= 1;
    order.push(name);
    if (name === "fails") throw new Error("down");
  };
  const first = queue(read("scout a"), undefined, { long: true });
  const rest = [
    queue(read("scout b"), undefined, { long: true }),
    queue(read("last game")),
    queue(read("fails")).catch(() => {}),
    queue(read("games")),
  ];
  await Promise.all([first, ...rest]);
  expect(order).toEqual(["scout a", "last game", "fails", "games", "scout b"]);
});
