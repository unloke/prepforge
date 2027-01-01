import { expect, it } from "vitest";
import { splitMarks } from "./pgn-symbols.js";

it("takes the annotations a note opens with off its words", () => {
  expect(splitMarks("!? \u00b1 The point")).toEqual({ marks: ["!?", "\u00b1"], body: "The point" });
  expect(splitMarks("!")).toEqual({ marks: ["!"], body: "" });
  expect(splitMarks("$138 Short of time")).toEqual({ marks: [], body: "Short of time" });
});

it("leaves a note that only contains a sign alone", () => {
  for (const note of ["Play this! Always", "N is for novelty", "=draw", "", null]) expect(splitMarks(note)).toEqual({ marks: [], body: note || "" });
});
