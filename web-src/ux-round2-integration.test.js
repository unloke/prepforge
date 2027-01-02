import { html } from "./html.js";
import { analysisHistoryResult } from "./analyze-orient.js";
import { describe, expect, it, vi } from "vitest";
import { normalizeSelection, selectionChips } from "./views/shared/source-composer.js";
import { appSource } from "./test-app-source.js";
import { asSlices } from "./state/as-slices.fixture.js";

const source = appSource();
function compile(marker, deps, prelude = "") {
  deps = { html, analysisHistoryResult, ...deps };
  const start = source.indexOf(marker);
  const end = source.indexOf("\n}\n", start) + 2;
  return new Function(...Object.keys(deps), `${prelude}\nreturn (${source.slice(start, end)});`)(...Object.values(deps));
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

describe("Recent analyses refresh ordering", () => {
  it.each(["success", "failure"])("an older %s cannot overwrite the post-save list", async (outcome) => {
    const old = deferred();
    const fresh = deferred();
    const host = { setAttribute() {}, removeAttribute() {}, get innerHTML() { return this._html ?? ""; }, set innerHTML(value) { this._html = String(value); }, querySelectorAll: () => [], querySelector: () => null };
    const deps = { myNames: () => [], paintShape: () => false, rememberShape: () => {}, ...asSlices({ pendingAnalysisDeletes: new Set() }), currentOwnerId: () => "owner", document: { getElementById: () => host }, shortDate: (iso) => String(iso || "").slice(0, 10),
      api: vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise) };
    const load = compile("async function loadAnalysisHistory(", deps, "let analysisHistorySeq = 0, historyFreshFor = null, historySaves = 0;");
    const first = load();
    const second = load();
    fresh.resolve({ analyses: [{ game_id: "new", white: "Me", black: "Opp" }] });
    await second;
    if (outcome === "success") old.resolve({ analyses: [] });
    else old.reject(new Error("old network failure"));
    await first;
    expect(String(host.innerHTML)).toContain('data-game-id="new"');
  });
});

describe("Recall from Recent analyses", () => {
  function recallHarness(api) {
    const appState = { analysis: null };
    const pgn = { setAttribute() {}, value: "x" };
    const deps = {
      ...asSlices(appState), api, analyzeView: null, document: { getElementById: () => pgn },
      analysisStudy: { flush: async () => {} },
      currentOwnerId: () => "owner",
      hideAnalysisHandoff: vi.fn(), resetAnalysisVariations: vi.fn(), showAnalysisPly: vi.fn(),
      renderAnalysis: vi.fn(async () => {}), revealAnalysisResults: vi.fn(),
      syncPgnFromTree: vi.fn(async () => {}), setStatus: vi.fn(), setStatusError: vi.fn(),
      orientAnalysisForSelf: vi.fn(), syncViewHeads: vi.fn(),
    };
    deps.ensureAnalyzeView = vi.fn(async () => ({ renderAnalysis: deps.renderAnalysis }));
    const start = source.indexOf("function invalidateAnalysisSource(");
    const helper = source.slice(start, source.indexOf("\n}\n", start) + 2);
    const recall = compile("async function recallAnalysis(", deps,
      `let analysisRecallSeq = 0, analyzePgnInputTimer = null, lastOrientedPgnPlayers = "";\n${helper}`);
    return { ...asSlices(appState), appState, deps, pgn, recall };
  }

  it("keeps the history row's player names, so the head is not 'Analysis board'", async () => {
    const api = vi.fn(async () => ({ game_id: "g1", moves: ["e4"] }));
    const { appState, deps, pgn, recall } = recallHarness(api);
    let boxAtRender = null;
    deps.renderAnalysis.mockImplementation(async () => { boxAtRender = pgn.value; });
    await recall("g1", { game_id: "g1", white: "Me", black: "Opp", result: "1-0" });
    expect(appState.analysis).toMatchObject({ white: "Me", black: "Opp", result: "1-0" });
    // A leftover PGN's tags outrank these names in the head, so the box is
    // emptied before the render reads it.
    expect(boxAtRender).toBe("");
  });

  it("a slower earlier recall cannot replace the game picked last", async () => {
    const old = deferred();
    const fresh = deferred();
    const api = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const { appState, deps, recall } = recallHarness(api);
    const first = recall("old", { white: "A", black: "B" });
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    const second = recall("new", { white: "Me", black: "Opp" });
    fresh.resolve({ game_id: "new", moves: ["e4"] });
    await second;
    old.resolve({ game_id: "old", moves: ["d4"] });
    await first;
    expect(appState.analysis.game_id).toBe("new");
    expect(deps.renderAnalysis).toHaveBeenCalledTimes(1);
  });
});

describe("Library initial chunk failure", () => {
  it("replaces the spinner with an actionable error and can retry as a guest", async () => {
    const classes = new Set(["is-loading"]);
    const retry = { addEventListener: vi.fn() };
    const host = { setAttribute() {}, removeAttribute() {}, get innerHTML() { return this._html ?? "spinner"; }, set innerHTML(value) { this._html = String(value); }, querySelector: () => retry };
    const card = { classList: { toggle: (name, on) => on ? classes.add(name) : classes.delete(name) } };
    const view = { renderSignedOut: vi.fn(), loadDashboard: vi.fn() };
    const ensureDashboardView = vi.fn().mockRejectedValueOnce(new Error("chunk missing")).mockResolvedValue(view);
    const deps = { ...asSlices({ signedIn: false }), ensureDashboardView, setStatusError: vi.fn(), plainError: String,
      document: { getElementById: () => host, querySelector: () => card } };
    const load = compile("async function loadDashboard(", deps);
    await load();
    expect(classes.has("is-loading")).toBe(false);
    expect(String(host.innerHTML)).toMatch(/Could not load your library/);
    expect(deps.setStatusError).not.toHaveBeenCalled(); // the page says it, once
    expect(retry.addEventListener).toHaveBeenCalledWith("click", expect.any(Function));
    await retry.addEventListener.mock.calls[0][1]();
    expect(view.renderSignedOut).toHaveBeenCalled();
    expect(view.loadDashboard).not.toHaveBeenCalled();
  });
});

describe("Games asks for a name only while it has none", () => {
  const paint = (state, selection, shape = null) => {
    const tray = { get innerHTML() { return this._html ?? ""; }, set innerHTML(value) { this._html = String(value); } };
    const paintFirstState = vi.fn();
    compile("function paintGamesSource(", {
      ...asSlices({ authKnown: true, ...state }), document: { getElementById: () => tray, querySelector: () => null }, selectionChips, normalizeSelection, lichessAccounts: () => [], gamesSourceSelection: () => ({ accountIds: [], external: [], ...selection }),
      paintFirstState, rememberShape: vi.fn(), readShape: () => shape,
    })();
    return { kind: paintFirstState.mock.calls[0][1], tray: String(tray.innerHTML) };
  };
  it.each(["all", "none", "subset"])("%s with no linked accounts and no names", (linkedMode) => {
    const out = paint({ signedIn: true, lichessAccounts: [], settings: {} }, { linkedMode });
    expect(out.kind).toBe("name");
    expect(out.tray).not.toContain("You · ");
  });
  it("a reload asks at once where the last visit asked, and waits where it showed games", () => {
    expect(paint({ signedIn: true }, {}, {}).kind).toBe("name");
    expect(paint({ signedIn: true }, {}, { "replay-results": [false, []] }).kind).toBe("");
  });
  it("external usernames stay usable without linking", () => {
    const out = paint({ signedIn: true }, { linkedMode: "all", external: ["Foe"] });
    expect(out.kind).toBe("");
    expect(out.tray).toContain("Foe");
  });
  it("an account is asked nothing until its links and settings are read", () => {
    expect(paint({ signedIn: true, settings: {} }, { linkedMode: "all" }).kind).toBe("");
    expect(paint({ signedIn: true, lichessAccounts: [], settings: null }, { linkedMode: "all" }).kind).toBe("");
  });
  it("a visitor is asked for a name like everyone; an unread session is asked nothing", () => {
    expect(paint({ signedIn: false }, { linkedMode: "all" }).kind).toBe("name");
    expect(paint({ signedIn: false, authKnown: false }, { linkedMode: "all" }).kind).toBe("");
  });
});

describe("Navigation during boot", () => {
  it("restoreWorkspaceLocation keeps a page picked mid-boot instead of the load URL", async () => {
    const appState = { currentView: "replay", signedIn: true };
    const deps = {
      ...asSlices(appState), switchView: vi.fn(), syncWorkspaceUrl: vi.fn(),
      parseWorkspaceLocation: vi.fn(() => ({ view: "dashboard" })), loadReturnState: vi.fn(),
      window: { location: { href: "http://x/#/dashboard" } },
    };
    const restore = compile("async function restoreWorkspaceLocation(", deps, "let navigatedDuringBoot = true;");
    await restore();
    expect(deps.parseWorkspaceLocation).not.toHaveBeenCalled();
    // Re-entered with the real session (it may have painted signed-out mid-boot).
    expect(deps.switchView).toHaveBeenCalledWith("replay");
    expect(deps.switchView).not.toHaveBeenCalledWith("dashboard", expect.anything());
  });

  it("without a boot-time click the URL route is restored as before", async () => {
    const appState = { currentView: "dashboard", signedIn: false };
    const deps = {
      ...asSlices(appState), switchView: vi.fn(), syncWorkspaceUrl: vi.fn(),
      parseWorkspaceLocation: vi.fn(() => ({ view: "teams" })), loadReturnState: vi.fn(),
      window: { location: { href: "http://x/#/teams" } }, releaseBootView: vi.fn(),
    };
    const restore = compile("async function restoreWorkspaceLocation(", deps, "let navigatedDuringBoot = false, workspaceNavigationSeq = 0, trainRouteSeq = 0, deferTrainEntry = false;");
    await restore();
    expect(deps.switchView).toHaveBeenCalledWith("teams", { fromUrl: true });
  });

  it("switchView marks only non-URL navigation before the workspace URL is ready", () => {
    const start = source.indexOf("function switchView(");
    const body = source.slice(start, source.indexOf("\n", start + 60));
    expect(source.slice(start, start + 240)).toMatch(/if \(!fromUrl && !workspaceUrlReady\) navigatedDuringBoot = true;/);
    expect(body).toContain("fromUrl");
  });
});
