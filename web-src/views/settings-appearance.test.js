import { expect, it, vi } from "vitest";
import { APPEARANCE_DEFAULTS } from "../core/prefs.js";
import { showUndoToast } from "../undo.js";
import { createAppearanceSection, readPreset } from "./settings-appearance.js";

vi.mock("../undo.js", () => ({ showUndoToast: vi.fn() }));
vi.mock("../board/ui.js", async (load) => ({ ...(await load()), setPieceStyle: vi.fn() }));
vi.mock("../core/prefs.js", async (load) => ({ ...(await load()), resetAppearancePrefs: vi.fn() }));

it("a pasted preset applies only the values its controls know", () => {
  // Every default can be copied and pasted back.
  expect(readPreset(JSON.stringify({ ...APPEARANCE_DEFAULTS, pieceStyle: "berlin" }))).toEqual({ ...APPEARANCE_DEFAULTS, pieceStyle: "berlin" });
  expect(readPreset('{"theme":"dark","density":"huge","fontScale":"xl","customAccent":"red","arrowOpacity":900}')).toEqual({ theme: "dark" });
  for (const raw of ["", "nope", "null", "{}", "[1,2]", '"dark"', '{"theme":"purple"}']) expect(readPreset(raw)).toBeNull();
});

it("offers the look that a reset replaced", async () => {
  const button = { addEventListener: (_, fn) => { button.click = fn; } };
  vi.stubGlobal("document", { getElementById: (id) => id === "settings-appearance-reset" ? button : null, querySelectorAll: () => [], documentElement: null });
  const values = { ...APPEARANCE_DEFAULTS, density: "compact" };
  const setPref = (key, value) => { values[key] = value; };
  createAppearanceSection({ pref: (key) => values[key], setPref }).bind();
  button.click();
  setPref("density", APPEARANCE_DEFAULTS.density);
  showUndoToast.mock.calls[0][0].onUndo();
  expect(values.density).toBe("compact");
});
