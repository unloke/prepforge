import { expect, it } from "vitest";
import { moverWinChanceAfter } from "./coach/features.js";

it("browser terminal mate zero respects its signed White score", () => {
  expect(moverWinChanceAfter({ cp: 100000, mate: 0 }, "white")).toBeGreaterThan(0.97);
  expect(moverWinChanceAfter({ cp: -100000, mate: 0 }, "white")).toBeLessThan(0.03);
});
