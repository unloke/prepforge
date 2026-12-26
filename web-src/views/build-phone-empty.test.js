import { expect, it } from "vitest";
import { cssSource } from "../test-styles-source.js";

it("reserves space for the panel and both safe insets on a short screen", () => {
  const phone = cssSource("phone.css");
  const edge = phone.match(/--board-edge: ([^;]+)/)[1];
  for (const term of ["100vw", "--viewport-height", "safe-area-inset-top", "safe-area-inset-bottom",
    "--phone-head-h", "--phone-bar-h", "--phone-tab-h"]) expect(edge).toContain(term);
  expect(phone).toContain("width: var(--board-edge)");
});
