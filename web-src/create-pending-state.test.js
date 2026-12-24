// i02: "Creating a repertoire feels slow." The create used to await the modal and
// then the POST with no pending state anywhere, so the click looked ignored until
// the server answered. These guard the two halves of the fix in the source, where
// no DOM exists to click around in: the modal's own pending state (showInputModal's
// onSubmit hook, also used by New team) and the optimistic empty repertoire that
// opens while the request runs, with its rollback.
import { describe, expect, it, vi } from "vitest";
import { html } from "./html.js";
import { localBoardInfo } from "./chess-local.js";
import { appSource } from "./test-app-source.js";
import { asSlices } from "./state/as-slices.fixture.js";

const source = appSource();
const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

function fakeEl() {
  const listeners = {};
  const classes = new Set();
  const attrs = {};
  const el = {
    dataset: {}, style: {}, hidden: false, textContent: "", title: "", innerHTML: "",
    disabled: false, className: "", name: "", value: "", children: [], parent: null, tagName: "DIV",
    classList: {
      add: (...names) => names.forEach((name) => classes.add(name)),
      remove: (...names) => names.forEach((name) => classes.delete(name)),
      contains: (name) => classes.has(name),
    },
    setAttribute: (key, value) => { attrs[key] = String(value); },
    getAttribute: (key) => (key in attrs ? attrs[key] : null),
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    fire: (type, event = {}) => (listeners[type] || [])
      .forEach((fn) => fn({ stopPropagation() {}, ...event })),
    appendChild(child) { child.parent = el; el.children.push(child); return child; },
    remove() { if (el.parent) el.parent.children = el.parent.children.filter((c) => c !== el); },
    querySelector: () => null,
    querySelectorAll: () => [],
    contains: () => false,
    focus() {},
  };
  return el;
}

// The modal showInputModal builds, stubbed down to what submit() touches.
function modalHarness() {
  const overlay = fakeEl();
  const cancelBtn = fakeEl();
  const okBtn = fakeEl();
  const errorEl = Object.assign(fakeEl(), { hidden: true });
  const nameField = Object.assign(fakeEl(), { name: "name", value: "Najdorf" });
  const colorField = Object.assign(fakeEl(), { name: "color", value: "white" });
  overlay.querySelector = (sel) => (sel === '[data-action="ok"]' ? okBtn
    : sel === '[data-action="cancel"]' ? cancelBtn
    : sel === '[data-form-error]' ? errorEl : null);
  overlay.querySelectorAll = (sel) => (sel === "[data-field]" ? [nameField, colorField]
    : sel === ".modal-footer .btn, [data-field]" ? [cancelBtn, okBtn, nameField, colorField] : []);
  const body = fakeEl();
  let document_ = { body, createElement: () => overlay, addEventListener() {}, removeEventListener() {} };
  const showInputModal = compileFunction("function showInputModal(", {
    html, document: document_, modalDialog: () => overlay,
    openModal: (el) => { body.appendChild(el); return () => el.remove(); },
  });
  return { overlay, okBtn, cancelBtn, nameField, colorField, errorEl, showInputModal };
}

function compileFunction(marker, deps) {
  const start = source.indexOf(marker);
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf("\n}\n", start) + 2;
  return new Function(...Object.keys(deps), `return (${source.slice(start, end)});`)(...Object.values(deps));
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("create dialogs hold a pending state while the request runs", () => {
  it("spins the Create button and locks the fields until the caller settles", async () => {
    const h = modalHarness();
    let closeWith = null;
    let release;
    const done = new Promise((resolve) => { release = resolve; });
    const show = h.showInputModal({
      title: "New repertoire",
      okLabel: "Create",
      fields: [{ name: "name" }, { name: "color" }],
      onSubmit: async (_values, close) => {
        closeWith = close;
        await done;
      },
    });
    await flush();
    h.okBtn.fire("click");
    // The click reads as work in progress instead of a dropped click.
    expect(h.okBtn.classList.contains("is-loading")).toBe(true);
    expect(h.okBtn.disabled).toBe(true);
    expect(h.nameField.disabled).toBe(true);
    expect(h.cancelBtn.disabled).toBe(true);
    expect(h.overlay.getAttribute("aria-busy")).toBe("true");
    // A second submit cannot double-fire while one is in flight.
    h.okBtn.fire("click");
    release();
    await vi.waitFor(() => expect(h.okBtn.classList.contains("is-loading")).toBe(false));
    expect(typeof closeWith).toBe("function"); // the caller keeps the dialog open until it decides
    h.overlay.remove(); // what the caller's close() would do
    expect(closeWith).not.toBeNull();
    expect(h.overlay.children).not.toContain(h.overlay);
  });

  it("a second Enter while the request runs does not send it twice", async () => {
    // Two quick Enters on Create sent two POSTs: the second Enter lands before
    // the dialog is gone and the button's disabled state does not stop a
    // keyboard submit.
    const h = modalHarness();
    let release;
    const done = new Promise((resolve) => { release = resolve; });
    const onSubmit = vi.fn(async (_values, close) => { await done; close(_values); });
    const show = h.showInputModal({ title: "New repertoire", fields: [{ name: "name" }], onSubmit });
    await flush();
    h.okBtn.fire("click");
    h.okBtn.fire("click");
    await flush();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    release();
    await expect(show).resolves.toMatchObject({ name: "Najdorf" });
  });

  it("dismisses the overlay at once when the caller opens its own view", async () => {
    const h = modalHarness();
    let release;
    const request = new Promise((resolve) => { release = resolve; });
    const show = h.showInputModal({
      title: "New repertoire",
      okLabel: "Create",
      dismissOnSubmit: true,
      fields: [{ name: "name" }],
      onSubmit: async (_values, close) => { await request; close({ created: true }); },
    });
    await flush();
    h.okBtn.fire("click");
    // The optimistic Build view is already visible: the form must not stay on
    // top of it while the request runs.
    expect(h.overlay.parent.children).not.toContain(h.overlay);
    release();
    await expect(show).resolves.toEqual({ created: true });
  });

  it("a failed submit re-enables the form instead of closing it", async () => {
    const h = modalHarness();
    const show = h.showInputModal({
      title: "New repertoire",
      okLabel: "Create",
      fields: [{ name: "name" }, { name: "color" }],
      onSubmit: async () => { throw new Error("offline"); },
    });
    await flush();
    h.okBtn.fire("click");
    await vi.waitFor(() => expect(h.okBtn.disabled).toBe(false));
    expect(h.okBtn.classList.contains("is-loading")).toBe(false);
    expect(h.nameField.disabled).toBe(false);
    expect(h.overlay.getAttribute("aria-busy")).toBe("false");
    expect(h.errorEl.textContent).toBe("offline");
    expect(h.errorEl.hidden).toBe(false);
    // Still open: the user can fix the name and try again.
    expect(h.overlay.parent).toBeTruthy();
    show.catch(() => {});
  });

  it("keeps entered values after failure and clears the error on retry", async () => {
    const h = modalHarness();
    const onSubmit = vi.fn()
      .mockRejectedValueOnce(new Error("Try again"))
      .mockImplementationOnce(async (values, close) => close(values));
    const show = h.showInputModal({ title: "Add member", fields: [{ name: "name" }], onSubmit });
    h.okBtn.fire("click");
    await vi.waitFor(() => expect(h.errorEl.hidden).toBe(false));
    expect(h.nameField.value).toBe("Najdorf");
    h.nameField.value = "Corrected";
    h.okBtn.fire("click");
    expect(h.errorEl.hidden).toBe(true);
    await expect(show).resolves.toMatchObject({ name: "Corrected" });
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("submits that carry no request still close with the field values", async () => {
    const h = modalHarness();
    const show = h.showInputModal({ title: "Rename", fields: [{ name: "name" }] });
    await flush();
    h.okBtn.fire("click");
    await expect(show).resolves.toMatchObject({ name: "Najdorf" });
  });

  it("Enter submits through the same pending path, not the old close()", () => {
    const start = source.indexOf("overlay.addEventListener(\"keydown\"", source.indexOf("function showInputModal("));
    const handler = source.slice(start, source.indexOf("data-action=\"cancel\"", start));
    expect(handler).toMatch(/submit\(\)/);
    expect(handler).not.toMatch(/close\(collect\(\)\)/);
  });
});

// i06: the Generate dialog's knobs read as one flat stack, and the move-count
// estimate — the one figure the decision turns on — sat at the bottom in 12px
// muted. The modal now renders a small-caps group label per named run of fields
// and a stat row whose <b> carries the range and whose <span> names the unit.
describe("input modal renders group labels and stat rows", () => {
  function renderModal(fields) {
    const overlay = fakeEl();
    const body = fakeEl();
    const okBtn = fakeEl();
    const cancelBtn = fakeEl();
    overlay.querySelector = (sel) => {
      if (sel === '[data-action="ok"]') return okBtn;
      if (sel === '[data-action="cancel"]') return cancelBtn;
      if (sel === "[data-field]") return null;
      return null;
    };
    let document_ = { body, createElement: () => overlay, addEventListener() {}, removeEventListener() {} };
    const showInputModal = compileFunction("function showInputModal(", {
      html, document: document_, modalDialog: () => overlay,
      openModal: (el) => { body.appendChild(el); return () => el.remove(); },
    });
    return { show: showInputModal({ title: "T", fields }), overlay };
  }

  // html`` indents the whole row; assertions care about the element order.
  const tight = (markup) => markup.replace(/\s+/g, " ");

  it("puts one group label before each named run of fields, none before the rest", () => {
    const { overlay } = renderModal([
      { name: "a", label: "A", group: "Coverage" },
      { name: "b", label: "B", group: "Coverage" },
      { name: "c", label: "C", group: "Models" },
    ]);
    const markup = tight(String(overlay.innerHTML));
    // Two runs, so two labels: not one per field.
    expect(markup.match(/modal-group-label/g)).toHaveLength(2);
    expect(markup).toContain('<div class="modal-group-label">Coverage</div> <label class="modal-field">');
    // A repeated group name does not repeat the label.
    const one = renderModal([{ name: "a", group: "G" }, { name: "b", group: "G" }]).overlay;
    expect(tight(String(one.innerHTML)).match(/modal-group-label/g)).toHaveLength(1);
    // Ungrouped fields (every existing caller) get no label at all.
    const plain = renderModal([{ name: "a" }, { name: "b" }]).overlay;
    expect(tight(String(plain.innerHTML))).not.toContain("modal-group-label");
  });

  it("writes a stat as the figure plus a unit, with no data-field to collect", () => {
    const { overlay } = renderModal([
      { name: "estimate", label: "140–340", type: "stat", unit: "new moves" },
    ]);
    expect(tight(String(overlay.innerHTML))).toContain(
      '<div class="modal-stat" data-note="estimate"><b>140–340</b><span>new moves</span></div>',
    );
    expect(String(overlay.innerHTML)).not.toContain("data-field");
  });

  it("keeps the note as a plain muted line (its callers still work)", () => {
    const { overlay } = renderModal([{ name: "n", label: "Members get read-only access.", type: "note" }]);
    expect(tight(String(overlay.innerHTML))).toContain(
      '<p class="modal-note muted" data-note="n">Members get read-only access.</p>',
    );
  });
});

describe("New team behaves like New repertoire", () => {
  const createTeam = source.slice(
    source.indexOf("async function createTeam("),
    source.indexOf("async function renameTeam("),
  );

  it("runs the request inside the dialog's pending state", () => {
    expect(createTeam).toMatch(/onSubmit: async \(result, close\) =>/);
    expect(createTeam).toMatch(/postJson\("\/api\/teams"/);
  });

  it("keeps the dialog open when the create fails", () => {
    const failure = createTeam.slice(createTeam.indexOf("} catch (error) {"));
    expect(failure).toMatch(/setStatusError\(error\.message\)/);
    expect(failure).not.toMatch(/close\(/);
  });
});

describe("createRepertoirePrompt opens the new repertoire optimistically", () => {
  it("dismisses the create form on submit and always settles the promise", () => {
    const slice = source.slice(
      source.indexOf("async function createRepertoirePrompt("),
      source.indexOf("// A local-only placeholder"),
    );
    expect(slice).toMatch(/dismissOnSubmit: true/);
    expect(slice).toMatch(/close\(payload\)/);
    expect(slice).toMatch(/close\(null\)/);
  });

  function repHarness(create) {
    const appState = {
      build: null, buildNodeById: new Map(), buildCurrentNodeId: null,
      buildPending: [], buildPendingDeletes: [], buildSyncState: "saved", trainingRepertoireId: null,
    };
    const board = { setOrientation: vi.fn(), setPosition: vi.fn() };
    const views = [];
    const rendered = [];
    const postJson = vi.fn(create);
    const prompt = compileFunctionRange("async function createRepertoirePrompt(", {
      ensureSession: async () => true,
      repertoireLimitMessage: () => null,
      // Like the real dialog: it resolves with what close() was given; a submit
      // that never closes leaves it open, which the user then cancels (null).
      showInputModal: (options) => new Promise((resolve) => {
        Promise.resolve(options.onSubmit({ name: "Najdorf", color: "black" }, resolve)).then(() => resolve(null));
      }),
      repertoireColorField: () => ({ name: "color", type: "select", options: ["white", "black"] }),
      normalizeRepertoireColor: (value) => (value === "black" ? "black" : "white"),
      optimisticEmptyRepertoire: undefined, // compiled in from the same range below
      postJson,
      hydrateBuild: vi.fn(async (payload) => { appState.build = payload; }),
      ...asSlices(appState), OUTBOX_TAB_ID: "tab",
      START_FEN, localBoardInfo, boards: { build: board },
      switchView: (name) => views.push(name),
      setStatus: vi.fn(),
      setStatusError: vi.fn(),
      repertoiresChanged: vi.fn(async () => {}),
      renderBuildRepHeader: () => rendered.push("header"),
      renderBuildSync: () => rendered.push("sync"),
      renderBuilderTree: () => rendered.push("tree"),
      syncWorkspaceUrl: () => rendered.push("url"),
    });
    return { ...asSlices(appState), appState, board, views, rendered, postJson, prompt };
  }

  it("puts the empty board and tree on screen before the server answers", async () => {
    let release;
    const create = new Promise((resolve) => { release = resolve; });
    const h = repHarness(() => create);
    const run = h.prompt({ defaultName: "Najdorf", defaultColor: "black" });
    await vi.waitFor(() => expect(h.postJson).toHaveBeenCalled());
    // Local-first: the tree exists while the request is still in flight.
    expect(h.buildState.build).toMatchObject({ name: "Najdorf", color: "black", writable: true, revision: 0 });
    expect(h.buildState.buildCurrentNodeId).toMatch(/^tmp-rep-tab-/);
    expect(h.buildState.buildSyncState).toBe("saved");
    expect(h.board.setOrientation).toHaveBeenCalledWith("black");
    expect(h.board.setPosition).toHaveBeenCalledWith(
      expect.objectContaining({ fen: START_FEN }),
    );
    expect(h.views).toEqual(["build"]);
    expect(h.rendered).toEqual(expect.arrayContaining(["header", "tree", "sync", "url"]));
    release({ repertoire_id: "rep-1", selected_node_id: "root-1", revision: 1, nodes: [] });
    await run;
    expect(h.buildState.build.repertoire_id).toBe("rep-1");
  });

  it("a failed create drops the empty tree and restores the previous one", async () => {
    const previous = {
      repertoire_id: "rep-0", name: "Italian", color: "white", revision: 4,
      selected_node_id: "root-0", nodes: [{ id: "root-0", fen: START_FEN, uci: null }],
    };
    const h = repHarness(async () => { throw new Error("Free plan: 3 repertoires max"); });
    h.buildState.build = previous;
    h.buildState.buildNodeById = new Map(previous.nodes.map((node) => [node.id, node]));
    h.buildState.buildCurrentNodeId = "root-0";
    await expect(h.prompt({})).resolves.toBeNull();
    expect(h.buildState.build).toBe(previous);
    expect(h.buildState.buildNodeById.get("root-0")).toBe(previous.nodes[0]);
    expect(h.buildState.buildCurrentNodeId).toBe("root-0");
    expect(h.board.setPosition).toHaveBeenLastCalledWith(
      expect.objectContaining({ fen: START_FEN }),
    );
    expect(h.postJson.mock.results).toBeTruthy();
  });

  it("keeps other repertoires' queued edits while the new one is created", async () => {
    const h = repHarness(async () => ({ repertoire_id: "rep-1", selected_node_id: "root-1", revision: 1, nodes: [] }));
    const queued = { repertoire_id: "rep-0", node_id: "n1", uci: "e2e4" };
    const deleted = { repertoire_id: "rep-0", node_id: "n2" };
    h.buildState.buildPending = [queued];
    h.buildState.buildPendingDeletes = [deleted];
    await h.prompt({});
    expect(h.buildState.buildPending).toEqual([queued]);
    expect(h.buildState.buildPendingDeletes).toEqual([deleted]);
  });

  it("a failed create returns to the move that was selected, on a playable board", async () => {
    const after = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    const previous = {
      repertoire_id: "rep-0", name: "Italian", color: "white", revision: 4, selected_node_id: "root-0",
      nodes: [{ id: "root-0", fen: START_FEN, uci: null }, { id: "n1", fen: after, uci: "e2e4" }],
    };
    const h = repHarness(async () => { throw new Error("offline"); });
    h.buildState.build = previous;
    h.buildState.buildNodeById = new Map(previous.nodes.map((node) => [node.id, node]));
    h.buildState.buildCurrentNodeId = "n1";
    await h.prompt({});
    expect(h.buildState.buildCurrentNodeId).toBe("n1");
    const last = h.board.setPosition.mock.calls.at(-1)[0];
    expect(last).toMatchObject({ fen: after, lastMove: "e2e4" });
    expect(last.legalMoves.length).toBeGreaterThan(0);
  });

  it("a failed create started from the Library goes back to the Library", async () => {
    const previous = {
      repertoire_id: "rep-0", name: "Italian", color: "white", revision: 4,
      selected_node_id: "root-0", nodes: [{ id: "root-0", fen: START_FEN, uci: null }],
    };
    const h = repHarness(async () => { throw new Error("offline"); });
    h.buildState.build = previous;
    h.buildState.buildNodeById = new Map(previous.nodes.map((node) => [node.id, node]));
    h.appState.currentView = "library";
    await h.prompt({});
    expect(h.views).toEqual(["build", "library"]);
    expect(h.buildState.build).toBe(previous);
  });

  it("resolves with the created repertoire, so a first Build move can play onto it", async () => {
    const payload = { repertoire_id: "rep-1", selected_node_id: "root-1", revision: 1, nodes: [] };
    const h = repHarness(async () => payload);
    await expect(h.prompt({ title: "Start a new repertoire" })).resolves.toBe(payload);
    expect(h.views).toEqual(["build"]);
  });

  it("reuses the open create dialog instead of opening a second one", async () => {
    // The Library offers New repertoire in the page head and the list header;
    // a second click while the dialog is open must not stack another dialog
    // (two Enters then sent two creates).
    let opens = 0;
    let close;
    const h = repHarness(async () => ({ repertoire_id: "rep-1", selected_node_id: "root-1", revision: 1, nodes: [] }));
    const prompt = compileFunctionRange("async function createRepertoirePrompt(", {
      ensureSession: async () => true,
      repertoireLimitMessage: () => null,
      showInputModal: () => { opens += 1; return new Promise((resolve) => { close = resolve; }); },
      repertoireColorField: () => ({ name: "color", type: "select", options: ["white", "black"] }),
    });
    const first = prompt({});
    const second = prompt({});
    expect(opens).toBe(1);
    close(null);
    // Both entries resolve to the one dialog's answer.
    await expect(second).resolves.toBeNull();
    close(null);
    await expect(first).resolves.toBeNull();
    // Once it has closed, the next New repertoire opens a fresh dialog.
    prompt({});
    expect(opens).toBe(2);
    close(null);
  });

  it("creates without leaving the current view when not opening it (Scout)", async () => {
    const payload = { repertoire_id: "rep-2", selected_node_id: "root-2", revision: 1, nodes: [] };
    const h = repHarness(async () => payload);
    await expect(h.prompt({ openAfter: false })).resolves.toBe(payload);
    expect(h.views).toEqual([]);
    expect(h.rendered).toEqual([]);
  });

  it("rolls all the way back when there was no repertoire to restore", async () => {
    const h = repHarness(async () => { throw new Error("offline"); });
    await expect(h.prompt({})).resolves.toBeNull();
    expect(h.buildState.build).toBeNull();
    expect(h.buildState.buildNodeById.size).toBe(0);
  });
});

// createRepertoirePrompt shares its file with the two helpers the optimistic open
// needs, so compile the whole run together.
function compileFunctionRange(marker, deps) {
  let start = source.indexOf(marker);
  expect(start).toBeGreaterThan(-1);
  // The one-dialog latch sits just above the function.
  start = source.lastIndexOf("let createRepertoireDialog", start);
  expect(start).toBeGreaterThan(-1);
  const rollback = source.indexOf("function rollbackOptimisticRepertoire(", start);
  expect(rollback).toBeGreaterThan(start);
  const end = source.indexOf("\n}\n", rollback) + 2;
  const block = source.slice(start, end);
  const fn = new Function(...Object.keys(deps), `${block}; return createRepertoirePrompt;`)(...Object.values(deps));
  return fn;
}
