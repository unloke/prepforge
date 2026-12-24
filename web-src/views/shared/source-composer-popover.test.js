import { beforeEach, describe, expect, it, vi } from "vitest";
import { openSourceComposer, positionPopover, selectionChips } from "./source-composer.js";
import { createScoutController } from "../scout-controller.js";

const linked = [
  { id: "a", username: "accountA", is_primary: true },
  { id: "b", username: "accountB", is_primary: false },
];

function makeDoc() {
  const listeners = {};
  const created = [];
  const docListeners = {};
  const popoverStyle = { style: {} };
  const overlay = {
    className: "",
    get innerHTML() { return this._html ?? ""; }, set innerHTML(value) { this._html = String(value); },
    dataset: {},
    _boxes: new Map(),
    querySelector: (sel) => {
      if (sel === ".src-popover") return popoverStyle;
      if (sel === "[data-src-self-checkbox]") return { focus: vi.fn() };
      if (sel === "[data-src-add]") return overlay._input;
      return null;
    },
    querySelectorAll: () => [],
    addEventListener: (name, handler) => {
      listeners[name] = handler;
    },
    remove: vi.fn(),
  };
  overlay._input = { value: "", focus: vi.fn() };
  const doc = {
    activeElement: { focus: vi.fn() },
    body: { appendChild: vi.fn(), contains: () => true },
    addEventListener: (name, handler) => {
      docListeners[name] = handler;
    },
    removeEventListener: vi.fn(),
    createElement: (tag) => {
      void tag;
      return overlay;
    },
  };
  const winListeners = {};
  const realAdd = globalThis.addEventListener;
  const realRemove = globalThis.removeEventListener;
  globalThis.addEventListener = (name, handler) => {
    winListeners[name] = handler;
  };
  globalThis.removeEventListener = vi.fn();
  return {
    doc,
    overlay,
    listeners,
    docListeners,
    popoverStyle,
    winListeners,
    restore: () => {
      globalThis.addEventListener = realAdd;
      globalThis.removeEventListener = realRemove;
    },
  };
}

describe("source composer popover", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("renders one shared surface: Self, linked rows, externals, Add, Done", async () => {
    const { doc, overlay, restore } = makeDoc();
    const changes = [];
    try {
      openSourceComposer({
        document: doc,
        selection: { linkedMode: "subset", accountIds: ["b"], external: ["Hikaru"] },
        linkedAccounts: linked,
        onChange: (sel) => changes.push(sel),
        onClose: () => {},
      });
      expect(String(overlay.innerHTML)).toContain("Self");
      expect(String(overlay.innerHTML)).toContain("accountA");
      expect(String(overlay.innerHTML)).toContain("accountB");
      expect(String(overlay.innerHTML)).toContain('aria-checked="mixed"');
      expect(String(overlay.innerHTML)).toContain("data-src-external");
      expect(String(overlay.innerHTML)).toContain("Hikaru");
      expect(String(overlay.innerHTML)).toContain("External");
      expect(String(overlay.innerHTML)).toContain("Add Lichess username");
      expect(String(overlay.innerHTML)).toContain("Done");
      expect(changes).toEqual([]);
    } finally {
      restore();
    }
  });

  it("deselects Self from the group checkbox and reselects back", async () => {
    const { doc, overlay, listeners, restore } = makeDoc();
    const changes = [];
    const metas = [];
    try {
      openSourceComposer({
        document: doc,
        selection: { linkedMode: "all", external: [] },
        linkedAccounts: linked,
        onChange: (sel, meta) => {
          changes.push(sel);
          metas.push(meta);
        },
        onClose: () => {},
      });
      listeners.click({
        target: { closest: (sel) => (sel === "[data-src-self-checkbox]" ? { checked: false } : null) },
      });
      expect(changes).toHaveLength(1);
      expect(changes[0]).toEqual({ linkedMode: "none", accountIds: [], external: [] });
      expect(metas[0]).toEqual({ selfState: "none" });
      expect(String(overlay.innerHTML)).not.toContain("checked");
      listeners.change({
        target: {
          closest: (sel) => (sel === "[data-src-self-checkbox]" ? { checked: false } : null),
        },
      });
      expect(changes).toHaveLength(1);
      listeners.click({
        target: { closest: (sel) => (sel === "[data-src-self-checkbox]" ? { checked: true } : null) },
      });
      expect(changes).toHaveLength(2);
      expect(changes[1]).toEqual({ linkedMode: "all", accountIds: [], external: [] });
      expect(metas[1]).toEqual({ selfState: "all" });
    } finally {
      restore();
    }
  });

  it("repositions on every render, resize, and scroll without changing anchor", async () => {
    const { doc, listeners, popoverStyle, winListeners, restore } = makeDoc();
    try {
      const anchor = {
        focus: vi.fn(),
        getBoundingClientRect: () => ({ left: 50, top: 50, bottom: 80, right: 120 }),
      };
      openSourceComposer({
        document: doc,
        anchor,
        selection: { linkedMode: "all" },
        linkedAccounts: linked,
        onChange: () => {},
        onClose: () => {},
      });
      expect(popoverStyle.style.position).toBe("fixed");
      const first = { top: popoverStyle.style.top, left: popoverStyle.style.left };
      listeners.click({
        target: { closest: (sel) => (sel === "[data-src-self-checkbox]" ? { checked: false } : null) },
      });
      expect({ top: popoverStyle.style.top, left: popoverStyle.style.left }).toEqual(first);
      expect(typeof winListeners.resize).toBe("function");
      expect(typeof winListeners.scroll).toBe("function");
      winListeners.resize();
      winListeners.scroll();
      expect({ top: popoverStyle.style.top, left: popoverStyle.style.left }).toEqual(first);
    } finally {
      restore();
    }
  });

  it("stays put when a toggle rebuilds the popover and the trigger reflows", async () => {
    const { doc, overlay, listeners, restore } = makeDoc();
    // Each render makes a fresh popover element, like the real innerHTML rebuild.
    let current = { style: {} };
    let html = "";
    Object.defineProperty(overlay, "innerHTML", {
      get: () => html,
      set: (v) => {
        html = v;
        current = { style: {} };
      },
    });
    const baseQuery = overlay.querySelector;
    overlay.querySelector = (sel) => (sel === ".src-popover" ? current : baseQuery(sel));
    try {
      let rect = { left: 50, top: 50, bottom: 80, right: 120 };
      const anchor = { focus: vi.fn(), getBoundingClientRect: () => rect };
      openSourceComposer({
        document: doc,
        anchor,
        selection: { linkedMode: "all" },
        linkedAccounts: linked,
        onChange: () => {},
        onClose: () => {},
      });
      const first = { top: current.style.top, left: current.style.left };
      // Unchecking Self removes a chip, the toolbar rewraps and the trigger moves.
      rect = { left: 120, top: 120, bottom: 150, right: 190 };
      listeners.click({
        target: { closest: (sel) => (sel === "[data-src-self-checkbox]" ? { checked: false } : null) },
      });
      expect({ top: current.style.top, left: current.style.left }).toEqual(first);
    } finally {
      restore();
    }
  });

  it("esc (the popover's light dismiss) closes, focus returns to the opener", async () => {
    const { doc, overlay, listeners, docListeners, restore } = makeDoc();
    const opener = { focus: vi.fn() };
    overlay.querySelector = (sel) => {
      if (sel === ".src-popover") return { style: {} };
      if (sel === "[data-src-self-checkbox]") return { focus: vi.fn() };
      if (sel === "[data-src-add]") return overlay._input;
      return null;
    };
    const closed = [];
    try {
      const handle = openSourceComposer({
        document: doc,
        anchor: opener,
        selection: null,
        linkedAccounts: linked,
        onClose: (sel) => closed.push(sel),
      });
      void docListeners;
      // The browser hides the popover on Escape and fires toggle; a second
      // close is a no-op.
      listeners.toggle({ newState: "closed" });
      listeners.toggle({ newState: "closed" });
      expect(opener.focus).toHaveBeenCalled();
      expect(closed).toHaveLength(1);
      expect(handle.getSelection()).toEqual({ linkedMode: "all", accountIds: [], external: [] });
    } finally {
      restore();
    }
  });

  it("adds and removes external usernames with accessible labels", async () => {
    const { doc, overlay, listeners, restore } = makeDoc();
    const changes = [];
    try {
      openSourceComposer({
        document: doc,
        selection: null,
        linkedAccounts: linked,
        onChange: (sel) => changes.push(sel),
        onClose: () => {},
        lookupUsername: async (name) => (name.toLowerCase() === "hikaru" ? "Hikaru" : null),
      });
      overlay._input.value = "hikaru";
      listeners.keydown({
        key: "Enter",
        preventDefault: vi.fn(),
        target: { matches: (sel) => sel === "[data-src-add]" },
      });
      // Lichess names the account: its own spelling is what gets saved.
      await vi.waitFor(() => expect(changes[0]?.external).toEqual(["Hikaru"]));
      expect(String(overlay.innerHTML)).toContain('aria-label="Remove Hikaru"');
      listeners.click({
        target: {
          closest: (sel) =>
            sel === "[data-src-remove-external]" ? { dataset: { srcRemoveExternal: "Hikaru" } } : null,
        },
      });
      expect(changes[1].external).toEqual([]);
    } finally {
      restore();
    }
  });

  it("refuses a name Lichess does not know, and says so", async () => {
    const { doc, overlay, listeners, restore } = makeDoc();
    const changes = [];
    try {
      openSourceComposer({
        document: doc,
        selection: null,
        linkedAccounts: linked,
        onChange: (sel) => changes.push(sel),
        onClose: () => {},
        lookupUsername: async () => null,
      });
      overlay._input.value = "Hikaruu";
      listeners.click({ target: { closest: (sel) => (sel === "[data-src-add-btn]" ? {} : null) } });
      await vi.waitFor(() => expect(String(overlay.innerHTML)).toContain("No Lichess player named Hikaruu"));
      expect(changes).toEqual([]);
      // The typed name stays in the field to be corrected.
      expect(String(overlay.innerHTML)).toContain('value="Hikaruu"');
      expect(String(overlay.innerHTML)).toContain('aria-invalid="true"');
    } finally {
      restore();
    }
  });

  it("does not add a name it could not check", async () => {
    const { doc, overlay, listeners, restore } = makeDoc();
    const changes = [];
    try {
      openSourceComposer({
        document: doc,
        selection: null,
        linkedAccounts: linked,
        onChange: (sel) => changes.push(sel),
        onClose: () => {},
        lookupUsername: async () => { throw new Error("offline"); },
      });
      overlay._input.value = "Hikaru";
      listeners.click({ target: { closest: (sel) => (sel === "[data-src-add-btn]" ? {} : null) } });
      await vi.waitFor(() => expect(String(overlay.innerHTML)).toContain("check Hikaru on Lichess. Try again."));
      expect(changes).toEqual([]);
    } finally {
      restore();
    }
  });

  it("removes an external source by unchecking its row", async () => {
    const { doc, overlay, listeners, restore } = makeDoc();
    const changes = [];
    try {
      openSourceComposer({
        document: doc,
        selection: { linkedMode: "none", external: ["Hikaru"] },
        linkedAccounts: linked,
        onChange: (sel) => changes.push(sel),
        onClose: () => {},
      });
      expect(String(overlay.innerHTML)).toContain("data-src-external-checkbox");
      listeners.change({
        target: {
          closest: (sel) =>
            sel === "[data-src-external-checkbox]"
              ? { checked: false, dataset: { srcExternalCheckbox: "Hikaru" } }
              : null,
        },
      });
      expect(changes[0].external).toEqual([]);
      expect(positionPopover).toBeTypeOf("function");
    } finally {
      restore();
    }
  });

  it("counts every picked source, not just the linked accounts on file", async () => {
    const { doc, overlay, restore } = makeDoc();
    try {
      openSourceComposer({
        document: doc,
        selection: { linkedMode: "all", external: ["DrNykterstein"] },
        linkedAccounts: [linked[0]],
        onChange: () => {},
        onClose: () => {},
      });
      // One linked account plus the added opponent — the header said "1 account".
      expect(String(overlay.innerHTML)).toContain("2 accounts");
    } finally {
      restore();
    }
  });

  it("shows each source once when a linked account is typed into Add or duplicated in external", async () => {
    const { doc, overlay, listeners, restore } = makeDoc();
    const changes = [];
    try {
      openSourceComposer({
        document: doc,
        selection: { linkedMode: "none", external: [] },
        linkedAccounts: linked,
        onChange: (sel) => changes.push(sel),
        onClose: () => {},
        lookupUsername: vi.fn(),
      });
      overlay._input.value = "accountA";
      listeners.click({ target: { closest: (sel) => (sel === "[data-src-add-btn]" ? {} : null) } });
      expect(changes).toHaveLength(1);
      expect(changes[0]).toEqual({ linkedMode: "subset", accountIds: ["a"], external: [] });
      expect(String(overlay.innerHTML)).not.toContain("data-src-external");
      expect(selectionChips({ linkedMode: "subset", accountIds: ["a"], external: ["accountA"] }, linked).chips).toEqual([
        { kind: "account", id: "a", label: "accountA", primary: true },
      ]);
    } finally {
      restore();
    }
  });

  it("hides the Scout chip tray while the source composer popover is open so added sources appear once", async () => {
    const { doc, overlay, listeners, restore } = makeDoc();
    const prevDoc = globalThis.document;
    const prevStorage = globalThis.localStorage;
    const prevFetch = globalThis.fetch;
    const store = new Map();
    const tray = { hidden: false, innerHTML: "", addEventListener: vi.fn() };
    let openHandler = null;
    const addBtn = {
      focus: vi.fn(),
      addEventListener: (name, fn) => {
        if (name === "click") openHandler = fn;
      },
      getBoundingClientRect: () => ({ left: 10, top: 10, bottom: 30, right: 60 }),
    };
    doc.getElementById = (id) => {
      if (id === "scout-source-chips") return tray;
      if (id === "scout-source-add") return addBtn;
      return null;
    };
    doc.querySelector ||= () => null;
    globalThis.document = doc;
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    };
    globalThis.fetch = vi.fn(async () => ({
      status: 200,
      ok: true,
      json: async () => ({ id: "hikaru", username: "Hikaru" }),
    }));
    try {
      const ctrl = createScoutController({
        ensureSession: async () => true,
        lichessAccounts: () => [],
      });
      ctrl.bindScoutSource();
      openHandler({ currentTarget: addBtn });
      expect(tray.hidden).toBe(true);
      expect(String(tray.innerHTML)).toBe("");

      overlay._input.value = "Hikaru";
      listeners.click({ target: { closest: (sel) => (sel === "[data-src-add-btn]" ? {} : null) } });
      await vi.waitFor(() => expect(String(overlay.innerHTML)).toContain('data-src-external="Hikaru"'));
      // While the popover is open, the chip tray stays hidden so Hikaru is only in the popover list.
      expect(tray.hidden).toBe(true);
      expect(String(tray.innerHTML)).toBe("");

      // Closing the popover reveals the chip tray with Hikaru shown once.
      listeners.toggle({ newState: "closed" });
      expect(tray.hidden).toBe(false);
      expect(String(tray.innerHTML)).toContain('data-scout-chip="Hikaru"');
    } finally {
      globalThis.document = prevDoc;
      globalThis.localStorage = prevStorage;
      globalThis.fetch = prevFetch;
      restore();
    }
  });
});
