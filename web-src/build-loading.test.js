import { html } from "./html.js";
import { describe, expect, it, vi } from "vitest";
import { localBoardInfo } from "./chess-local.js";
import { appSource } from "./test-app-source.js";
import { parseWorkspaceLocation, serializeWorkspaceLocation, workspaceLocationFromState } from "./workspace-url.js";
import { buildNodeAt } from "./build-path.js";
import { asSlices, sliceArgs } from "./state/as-slices.fixture.js";

const source = appSource();
function compile(marker, deps) {
  deps = { html, paintBuildSkeleton: vi.fn(), loadingSide: () => null, rememberBuildShape: vi.fn(), ...deps };
  const start = source.indexOf(marker);
  const end = source.indexOf("\n}\n", start) + 2;
  return new Function(...Object.keys(deps), `return (${source.slice(start, end)});`)(...Object.values(deps));
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

function harness() {
  const parent = { id: "A-root", fen: FEN, uci: null, arrows: ["Ga1a2"], circles: ["Gb3"] };
  const appState = {
    currentView: "dashboard", buildLoading: false,
    build: { repertoire_id: "A", nodes: [parent] },
    buildCurrentNodeId: parent.id, buildNodeById: new Map([[parent.id, parent]]), buildOps: [],
  };
  const elements = new Map();
  const getElementById = (id) => {
    if (!elements.has(id)) elements.set(id, {
      hidden: false, innerHTML: "", classList: { toggle: vi.fn() }, setAttribute: vi.fn(),
    });
    return elements.get(id);
  };
  const board = {
    fen: FEN, legalMoves: localBoardInfo(FEN).legal_moves,
    setPosition(next) { Object.assign(this, next); },
    setAnnotations: vi.fn(), setOrientation: vi.fn(),
  };
  const common = {
    showBuildNodeLabel: vi.fn(), START_FEN: FEN,
    ...asSlices(appState), boards: { build: board }, document: { getElementById }, localBoardInfo,
    takeBuildPreview: vi.fn(), renderBuildRepHeader: vi.fn(), renderBuilderTree: vi.fn(), syncViewHeads: vi.fn(),
    paintBuildEmpty: vi.fn(),
    switchView: (name) => { appState.currentView = name; },
  };
  const loading = compile("function setBuildLoading(", common);
  const requests = new Map();
  const hydrateBuild = vi.fn(async (payload) => {
    appState.build = payload;
    board.setPosition({ fen: FEN, legalMoves: localBoardInfo(FEN).legal_moves });
  });
  const urlOperations = [];
  const window = { location: { href: "http://test/#/dashboard", pathname: "/", search: "", hash: "#/dashboard" } };
  const remember = (href) => {
    const url = new URL(href, "http://test");
    Object.assign(window.location, { href: url.href, pathname: url.pathname, search: url.search, hash: url.hash });
  };
  const history = {
    pushState(_loc, _unused, href) { urlOperations.push({ href, push: true }); remember(href); },
    replaceState(_loc, _unused, href) { urlOperations.push({ href, push: false }); remember(href); },
  };
  const syncStart = source.indexOf("function syncWorkspaceUrl(");
  const syncBody = source.slice(syncStart, source.indexOf("\n}\n", syncStart) + 2);
  const syncWorkspaceUrl = new Function("buildNodePath", "parseWorkspaceLocation", "window", "history", "workspaceLocationFromState", "serializeWorkspaceLocation", "appState", "analysisState", "buildState", "trainState", "replayState", "teamsState", "settingsState",
    `const URL_WRITE_GAP_MS = 0; let workspaceUrlReady = true, urlWrittenAt = 0, urlWriteTimer = null; return (${syncBody});`)(() => null, parseWorkspaceLocation, window, history, workspaceLocationFromState, serializeWorkspaceLocation, ...sliceArgs(appState));
  const deps = {
    ...common, setBuildLoading: loading, buildPlace: vi.fn(() => null), hasPendingBuildOpsFor: (id) => appState.buildOps.some((op) => op.repertoire_id === id), settleBuildOutbox: vi.fn(async () => {}),
    ensureMoveTreeRenderer: vi.fn(async () => {}),
    api: vi.fn((path, { signal }) => {
      const id = new URL(path, "http://test").searchParams.get("repertoire_id");
      const request = { ...deferred(), signal }; requests.set(id, request); return request.promise;
    }),
    hydrateBuild, setStatusError: vi.fn(), syncWorkspaceUrl, updateBuildReadOnlyUi: vi.fn(),
    parseWorkspaceLocation, buildNodeAt, window,
  };
  // Keep the real request sequence in one closure, like the application.
  const start = source.indexOf("async function editRepertoire(");
  const end = source.indexOf("\n}\n", start) + 2;
  const edit = new Function(...Object.keys(deps),
    `let buildLoadSeq = 0, workspaceNavigationSeq = 0, workspaceUrlReady = true, navigatedDuringBoot = false;
      ${source.slice(start, end)}; return editRepertoire;`)(...Object.values(deps));
  const optimisticBoardMove = vi.fn();
  const move = compile("async function onBuildBoardMove(", {
    ...common, optimisticBoardMove, isBuildReadOnly: () => false,
  });
  return { ...asSlices(appState), appState, board, edit, move, requests, hydrateBuild, optimisticBoardMove, deps, getElementById, urlOperations, window, history };
}
async function waitForRequest(h, id) {
  await vi.waitFor(() => expect(h.requests.has(id)).toBe(true));
}
const payload = (id) => ({ repertoire_id: id, nodes: [], selected_node_id: null });

describe("repertoire load isolation", () => {
  it("blocks old-tree input until the new tree is hydrated", async () => {
    const h = harness();
    const load = h.edit("B");
    await waitForRequest(h, "B");
    expect(h.deps.ensureMoveTreeRenderer).toHaveBeenCalledOnce();
    expect(h.deps.api).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ responseType: "large-json" }));
    expect(h.appState.currentView).toBe("build");
    expect(h.getElementById("view-build").inert).toBe(true);
    expect(h.board.legalMoves).toEqual([]);
    await h.move("e2e4");
    expect(h.optimisticBoardMove).not.toHaveBeenCalled();
    expect(h.buildState.buildOps).toEqual([]);
    h.requests.get("B").resolve(payload("B"));
    await load;
    expect(h.buildState.build.repertoire_id).toBe("B");
    expect(h.buildState.buildLoading).toBe(false);
    expect(h.getElementById("view-build").inert).toBe(false);
    expect(h.board.legalMoves).toContain("e2e4");
  });

  it("pushes the scoped Build URL when the opening navigation starts", async () => {
    const h = harness();
    const load = h.edit("B");
    await waitForRequest(h, "B");
    const opening = [{ href: "/#/build?rep=B", push: true }];
    expect(h.urlOperations).toEqual(opening);
    h.requests.get("B").resolve(payload("B"));
    await load;
    expect(h.urlOperations).toEqual(opening);
  });

  it("does not push or rewrite the URL for a URL-restored opening", async () => {
    const h = harness();
    const load = h.edit("B", null, { fromUrl: true });
    await waitForRequest(h, "B");
    expect(h.urlOperations).toEqual([]);
    h.requests.get("B").resolve(payload("B"));
    await load;
    expect(h.urlOperations).toEqual([]);
  });

  it("opens the position the address names, and keeps naming it while the tree loads", async () => {
    const h = harness();
    const hash = "#/build?rep=B&node=e2e4-c7c5";
    Object.assign(h.window.location, { href: `http://test/${hash}`, hash });
    const load = h.edit("B", null, { fromUrl: true });
    await waitForRequest(h, "B");
    h.deps.syncWorkspaceUrl();
    expect(h.urlOperations).toEqual([]);
    const tree = { ...payload("B"), nodes: [{ id: "r", parent_id: null }, { id: "a", parent_id: "r", uci: "e2e4" }, { id: "b", parent_id: "a", uci: "c7c5" }] };
    h.requests.get("B").resolve(tree);
    await load;
    expect(h.hydrateBuild).toHaveBeenCalledWith(tree, "b", { revealSelection: true });
  });

  it("does not touch the URL when a load finishes after leaving Build", async () => {
    const h = harness();
    const load = h.edit("B");
    await waitForRequest(h, "B");
    h.urlOperations.length = 0;
    h.appState.currentView = "teams";
    h.requests.get("B").resolve(payload("B"));
    await load;
    expect(h.urlOperations).toEqual([]);
  });

  it("reselecting the same open Build does not add another history entry", async () => {
    const h = harness();
    const first = h.edit("B");
    await waitForRequest(h, "B");
    h.requests.get("B").resolve(payload("B"));
    await first;
    h.requests.delete("B");
    const second = h.edit("B");
    await waitForRequest(h, "B");
    h.requests.get("B").resolve(payload("B"));
    await second;
    expect(h.urlOperations).toEqual([{ href: "/#/build?rep=B", push: true }]);
  });

  it("hydration applies the current sharing role without rewriting the Build URL", async () => {
    const appState = {
      buildLoading: true, build: null, buildNodeById: new Map(),
      buildOps: [], buildIdMap: {},
    };
    const syncWorkspaceUrl = vi.fn(), announceRepertoireChanged = vi.fn(), updateBuildReadOnlyUi = vi.fn();
    const hydrate = compile("async function hydrateBuild(", {
      ...asSlices(appState), coverageView: null, clearTimeout: vi.fn(), boards: {}, announceRepertoireChanged, updateBuildReadOnlyUi, LAST_BUILD_KEY: "", LAST_BUILD_SIDE_KEY: "", writeLayoutPref: vi.fn(), buildMastery: { refresh: vi.fn() },
      renderBuildRepHeader: vi.fn(), selectBuildNode: vi.fn(async () => {}),
      reapplyBuildOps: vi.fn(),
      indexBuildNodes: (nodes) => new Map(nodes.map((node) => [node.id, node])),
      resolveBuildId: (id) => id,
      renderBuildSync: vi.fn(), scheduleReplyMeasure: vi.fn(), syncWorkspaceUrl, hasPendingBuildOpsFor: () => false,
      setBuildSync: vi.fn(), scheduleBuildFlush: vi.fn(),
    });
    const payload = { repertoire_id: "B", nodes: [{ id: "root", depth: 0 }], selected_node_id: "root" };
    for (const role of ["view", "copy", "edit", "owner"]) {
      const refreshed = { ...payload, role };
      await hydrate(refreshed);
      expect(updateBuildReadOnlyUi).toHaveBeenLastCalledWith(refreshed);
      expect(announceRepertoireChanged).toHaveBeenLastCalledWith({ repertoireId: "B", tree: refreshed });
    }
    expect(syncWorkspaceUrl).not.toHaveBeenCalled();
  });

  it("restores the cached tree and replaces the failed URL after a 503", async () => {
    const h = harness();
    const load = h.edit("B");
    await waitForRequest(h, "B");
    expect(h.board.setAnnotations).toHaveBeenLastCalledWith([], []);
    h.requests.get("B").reject(Object.assign(new Error("Service unavailable"), { status: 503 }));
    await load;
    expect(h.buildState.build.repertoire_id).toBe("A");
    expect(h.buildState.buildLoading).toBe(false);
    expect(h.board.legalMoves).toContain("e2e4");
    expect(h.board.setAnnotations).toHaveBeenLastCalledWith(["Ga1a2"], ["Gb3"]);
    expect(h.deps.setStatusError).toHaveBeenCalledWith("Service unavailable");
    expect(h.urlOperations).toEqual([
      { href: "/#/build?rep=B", push: true },
      { href: "/#/build?rep=A", push: false },
    ]);
    expect(h.window.location.hash).toBe("#/build?rep=A");
  });

  it("opens another repertoire while this one's edits cannot be saved, and keeps them", async () => {
    const h = harness();
    const pending = { id: "tmp-e4", do: "add", parent: "A-root", uci: "e2e4", repertoire_id: "A" };
    h.buildState.buildOps.push(pending);
    const load = h.edit("B");
    await waitForRequest(h, "B");
    expect(h.deps.settleBuildOutbox).not.toHaveBeenCalled();
    h.requests.get("B").resolve(payload("B"));
    await load;
    expect(h.buildState.build.repertoire_id).toBe("B");
    expect(h.buildState.buildOps).toEqual([pending]);
  });

  it("opens a repertoire where the player last stood in it", async () => {
    const h = harness();
    h.deps.buildPlace.mockReturnValue("e2e4");
    const load = h.edit("B");
    await waitForRequest(h, "B");
    const tree = { ...payload("B"), nodes: [{ id: "r", parent_id: null }, { id: "a", parent_id: "r", uci: "e2e4" }] };
    h.requests.get("B").resolve(tree);
    await load;
    expect(h.hydrateBuild).toHaveBeenCalledWith(tree, "a", { revealSelection: true });
  });

  it("turns the board back and names the repertoire that did not open", async () => {
    const h = harness();
    h.appState.build.color = "black";
    h.appState.repertoireList = [{ id: "B", name: "Italian", color: "white" }];
    const load = h.edit("B");
    await waitForRequest(h, "B");
    h.requests.get("B").reject(new Error("You're offline."));
    await load;
    expect(h.board.setOrientation).toHaveBeenLastCalledWith("black");
    expect(h.deps.setStatusError).toHaveBeenCalledWith("Couldn't open Italian: You're offline.");
  });

  it("does not rewrite the new URL when a failure arrives after leaving Build", async () => {
    const h = harness();
    const load = h.edit("B");
    await waitForRequest(h, "B");
    h.appState.currentView = "analyze";
    h.history.pushState(null, "", "/#/analyze?ply=4");
    h.urlOperations.length = 0;
    h.requests.get("B").reject(new Error("offline"));
    await load;
    expect(h.urlOperations).toEqual([]);
    expect(h.window.location.hash).toBe("#/analyze?ply=4");
  });

  it("asks to reveal a valid explicit target when opening from another view", async () => {
    const h = harness();
    const load = h.edit("B", "branch");
    await waitForRequest(h, "B");
    const response = { ...payload("B"), nodes: [{ id: "branch" }] };
    h.requests.get("B").resolve(response);
    await load;
    expect(h.hydrateBuild).toHaveBeenCalledWith(response, "branch", { revealSelection: true });
  });

  it("a superseded response cannot hydrate or unlock the newer load", async () => {
    const h = harness();
    const first = h.edit("B"); await waitForRequest(h, "B");
    const second = h.edit("C"); await waitForRequest(h, "C");
    expect(h.requests.get("B").signal.aborted).toBe(true);
    expect(h.requests.get("C").signal.aborted).toBe(false);
    h.requests.get("B").resolve(payload("B")); await first;
    expect(h.hydrateBuild).not.toHaveBeenCalled();
    expect(h.buildState.buildLoading).toBe(true);
    h.requests.get("C").resolve(payload("C")); await second;
    expect(h.buildState.build.repertoire_id).toBe("C");
    expect(h.buildState.buildLoadRequest).toBeNull();
  });

  it("does not navigate back when the user leaves during loading", async () => {
    const h = harness();
    const load = h.edit("B"); await waitForRequest(h, "B");
    h.appState.currentView = "teams";
    h.requests.get("B").resolve(payload("B")); await load;
    expect(h.appState.currentView).toBe("teams");
    expect(h.buildState.buildLoading).toBe(false);
  });
});

describe("route back to the shown tree while another loads", () => {
  it("compares the URL against the loading target, not the stale tree", async () => {
    const h = harness();
    const shown = compile("function shownOrLoadingRepertoireId(", { ...asSlices(h.appState),  });
    expect(shown()).toBe("A");
    const load = h.edit("B"); await waitForRequest(h, "B");
    // Still showing A's tree, but B is what will land: a route to A must reopen A.
    expect(h.buildState.build.repertoire_id).toBe("A");
    expect(shown()).toBe("B");
    h.requests.get("B").resolve(payload("B")); await load;
    expect(shown()).toBe("B");
  });
});
