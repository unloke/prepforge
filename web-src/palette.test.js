import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Ctrl+K opens on the cached list; the fresh one lands behind it.
let answer;
vi.mock("./core/api.js", () => ({ activeViewName: () => "dashboard", api: vi.fn(), currentOwnerId: () => "me" }));
vi.mock("./repertoire-listing.js", () => ({
  acceptRepertoireListing: () => true,
  fetchRepertoireListing: () => new Promise((resolve) => { answer = resolve; }),
}));
vi.mock("./build-entry.js", () => ({ isBuildReadOnly: () => false }));
vi.mock("./core/dialog.js", () => ({ openModal: (el) => { el.open = true; return () => { el.open = false; }; } }));

const { openPalette, bindCommandPalette, createPalette } = await import("./palette.js");
const { appState } = await import("./core/state.js");

const listeners = {};
const element = (id) => ({
  id, value: "", open: false, innerHTML: "", querySelectorAll: () => [], querySelector: () => null,
  setAttribute() {}, removeAttribute() {}, addEventListener: (type, fn) => { listeners[`${id}:${type}`] = fn; },
});

describe("the open palette and the listing that lands behind it", () => {
  let opened;
  beforeEach(() => {
    const els = Object.fromEntries(["command-palette", "palette-input", "palette-results"].map((id) => [id, element(id)]));
    globalThis.document = { getElementById: (id) => els[id] || null, querySelector: () => null, activeElement: null };
    opened = [];
    createPalette({ editRepertoire: (id) => opened.push(id), switchView: (view) => opened.push(view) });
    bindCommandPalette();
    Object.assign(appState, {
      signedIn: true, repertoireList: [{ id: "a", name: "Zz mine", color: "white" }], sharedRepertoireList: [],
    });
  });
  afterEach(() => { delete globalThis.document; });

  it("finds shared repertoires, and Enter runs the row that was chosen", async () => {
    openPalette();
    const input = document.getElementById("palette-input");
    input.value = "zz";
    listeners["palette-input:input"]({ target: input });
    answer({ repertoires: [{ id: "b", name: "Zz a newer one" }, { id: "a", name: "Zz mine" }], shared: [{ id: "s", name: "Zz theirs" }] });
    await new Promise((resolve) => setTimeout(resolve));
    const shown = String(document.getElementById("palette-results").innerHTML);
    expect(shown).toContain("Zz theirs");
    expect(shown.indexOf("Zz a newer one")).toBeLessThan(shown.indexOf("Zz mine"));
    listeners["palette-input:keydown"]({ key: "Enter", target: input, preventDefault() {}, stopPropagation() {} });
    expect(opened).toEqual(["a"]);
  });
});
