import { expect, it } from "vitest";
import { APPEARANCE_DEFAULTS } from "../core/prefs.js";
import { readPreset } from "./settings-appearance.js";

it("a pasted preset applies only the values its controls know", () => {
  // Every default can be copied and pasted back.
  expect(readPreset(JSON.stringify({ ...APPEARANCE_DEFAULTS, pieceStyle: "berlin" }))).toEqual({ ...APPEARANCE_DEFAULTS, pieceStyle: "berlin" });
  expect(readPreset('{"theme":"dark","density":"huge","fontScale":"xl","customAccent":"red","arrowOpacity":900}')).toEqual({ theme: "dark" });
  for (const raw of ["", "nope", "null", "{}", "[1,2]", '"dark"', '{"theme":"purple"}']) expect(readPreset(raw)).toBeNull();
});
