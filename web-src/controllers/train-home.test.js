// Train Home: one loop (Home → Session → Result) for the Due queue, line
// rehearsal and practice games. Every entry sets its scope explicitly, so a
// one-repertoire queue is never served when "all repertoires" was asked for.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDocument, setup } from "./train-home.fixture.js";
import {
  createTrainHome, dueIn, dueMeta, dueStartState, loadTrainRepertoireOptions, outlookHtml, outlookShape, playBook, showTrainResult, trainRowError, trainScopeLabel, trainScreenOf,
} from "./train-home.js";
import { readTrainPreviewShape, rememberTrainPreviewShape } from "./train-preview.js";
import { refreshRepertoireListing } from "../repertoire-listing.js";
import { saveRun } from "../train-history.js";
import { provideApp } from "../core/app-context.js";
import { formatWorkspaceHash, workspaceLocationFromState } from "../workspace-url.js";
vi.mock("../core/api.js", async (orig) => ({ ...await orig(), api: vi.fn(), playerDayQuery: vi.fn() }));
vi.mock("../train-play.js", async (orig) => ({ ...await orig(), confirmAbandonGame: vi.fn() }));
vi.mock("./train-session.js", () => import("./train-session.fixture.js"));
vi.mock("../account-entry.js", async (orig) => ({ ...await orig(), ensureSession: vi.fn(async () => true) }));
vi.mock("../train-banner.js", () => ({ setTrainBanner: vi.fn(), updateTrainTurnBadge: vi.fn() }));

let doc;
beforeEach(() => {
  doc = fakeDocument();
  vi.stubGlobal("document", doc);
});
afterEach(() => vi.unstubAllGlobals());

describe("which screen is up", () => {
  it("is Home with nothing running", () => {
    expect(trainScreenOf({ trainMode: "smart" })).toBe("home");
    expect(trainScreenOf({ trainMode: "play" })).toBe("home");
  });

  it("is the Session while a drill is starting or has a prompt", () => {
    expect(trainScreenOf({ trainMode: "smart", trainStarting: true })).toBe("session");
    expect(trainScreenOf({ trainMode: "smart", smart: { prompt: {} } })).toBe("session");
    expect(trainScreenOf({ trainMode: "all_lines", smart: { prompt: {}, rehearse: true } })).toBe("session");
  });

  it("is the Session for a live game and the Result once it ends", () => {
    expect(trainScreenOf({ trainMode: "play", playStarting: {} })).toBe("session");
    expect(trainScreenOf({ trainMode: "play", trainStarting: true })).toBe("session");
    expect(trainScreenOf({ trainMode: "play", play: { active: true } })).toBe("session");
    expect(trainScreenOf({ trainMode: "play", play: { active: false } })).toBe("result");
  });

  it("shows a Result only for the mode that produced it", () => {
    expect(trainScreenOf({ trainMode: "smart", trainResult: { mode: "smart" } })).toBe("result");
    expect(trainScreenOf({ trainMode: "all_lines", trainResult: { mode: "smart" } })).toBe("home");
  });
});

describe("openTrain", () => {
  it("a repertoire's own Train serves that repertoire's queue and names it", async () => {
    const { appState, deps } = setup();
    await createTrainHome(deps).openTrain({ mode: "smart", repertoireId: "r1" });
    expect(appState.trainScope).toEqual({ repertoireId: "r1", label: "Italian" });
    expect(deps.switchView).toHaveBeenCalledWith("train");
    expect(deps.startTraining).toHaveBeenCalledWith("smart", expect.objectContaining({ fresh: false, repertoireId: "r1", targetNodeIds: [] }));
    expect(doc.getElementById("view-train").dataset.trainScreen).toBe("session");
    expect(doc.getElementById("train-scope-chip").textContent).toBe("Italian");
  });

  it("no repertoire means all of them, never the last scoped queue", async () => {
    const { appState, deps } = setup({ trainScope: { repertoireId: "r1", label: "Italian" } });
    await createTrainHome(deps).openTrain({ mode: "smart" });
    expect(appState.trainScope.repertoireId).toBeNull();
    expect(trainScopeLabel(appState)).toBe("All repertoires");
    expect(deps.startTraining).toHaveBeenCalledWith("smart", expect.objectContaining({ fresh: false, repertoireId: null, targetNodeIds: [] }));
  });

  it("a guarded route entry does not reopen Train after losing the route", async () => {
    const { deps } = setup();
    let current = true;
    deps.confirmAbandonGame.mockImplementation(async () => { current = false; return true; });
    await createTrainHome(deps).openTrain({ mode: "smart", repertoireId: "r1", isCurrent: () => current });
    expect(deps.switchView).not.toHaveBeenCalledWith("train");
    expect(deps.startTraining).not.toHaveBeenCalled();
  });

  it("a start begun on Train does not continue after the user leaves", async () => {
    const { deps } = setup({ currentView: "train" });
    deps.confirmAbandonGame.mockImplementation(async () => { deps.switchView("games"); return true; });
    await createTrainHome(deps).openTrain({ mode: "smart", repertoireId: "r1" });
    expect(deps.startTraining).not.toHaveBeenCalled();
  });

  it("a Feeling Lucky game names its source in the scope chip", () => {
    const play = { book: "maia", userColor: "white", luckyReason: "titled-game", luckyPhase: "middlegame", luckySource: "lichess-tv" };
    expect(trainScopeLabel({ trainMode: "play", play })).toBe("Live Lichess game · middlegame");
    expect(trainScopeLabel({ trainMode: "play", play: { ...play, luckyReason: "db-critical", luckyPhase: null } })).toBe("Master game · critical");
  });

  it("picked targets always build a fresh queue", async () => {
    const { deps } = setup();
    await createTrainHome(deps).openTrain({ mode: "smart", repertoireId: "r1", targets: ["n1", "n2"] });
    expect(deps.startTraining).toHaveBeenCalledWith("smart", expect.objectContaining({ fresh: true, repertoireId: "r1", targetNodeIds: ["n1", "n2"] }));
  });

  it("a shared repertoire can be rehearsed like an owned one", async () => {
    const { appState, deps } = setup();
    await createTrainHome(deps).openTrain({ mode: "all_lines", repertoireId: "s1" });
    expect(appState.trainingRepertoireId).toBe("s1");
    expect(deps.startTraining).toHaveBeenCalledWith("all_lines", expect.objectContaining({ repertoireId: "s1" }));
  });

  it("a live game is only left after the player agrees", async () => {
    const { appState, deps } = setup({ play: { active: true, history: ["e2e4"] }, trainMode: "play" });
    deps.confirmAbandonGame.mockResolvedValueOnce(false);
    await expect(createTrainHome(deps).openTrain({ mode: "smart" })).resolves.toBe(false);
    expect(deps.startTraining).not.toHaveBeenCalled();
    expect(appState.play).toEqual({ active: true, history: ["e2e4"] });
  });

  it("Random position does not start when the player keeps the live game", async () => {
    const play = { active: true, history: ["e2e4"] };
    const { appState, deps } = setup({ currentView: "train", play, trainMode: "play" });
    deps.confirmAbandonGame.mockResolvedValueOnce(false);
    createTrainHome(deps);
    await doc.getElementById("feeling-lucky").listeners.click();
    expect(deps.onFeelingLucky).not.toHaveBeenCalled();
    expect(deps.startPlaySessionTracked).not.toHaveBeenCalled();
    expect(appState.play).toBe(play);
  });

  it("Random position starts after the player leaves the live game", async () => {
    const play = { active: true, history: ["e2e4"] };
    const { appState, deps } = setup({ currentView: "train", play, trainMode: "play" });
    deps.confirmAbandonGame.mockResolvedValueOnce(true);
    createTrainHome(deps);
    await doc.getElementById("feeling-lucky").listeners.click();
    expect(deps.onFeelingLucky).toHaveBeenCalledTimes(1);
    expect(appState.play).toBeNull();
  });

  it("Play starts a game without touching the drill endpoints", async () => {
    const { deps } = setup();
    await createTrainHome(deps).openTrain({ mode: "play" });
    expect(deps.startPlaySessionTracked).toHaveBeenCalled();
    expect(deps.startTraining).not.toHaveBeenCalled();
  });
});

describe("‹ Train", () => {
  it("drops the live drill and goes Home, where the preview is fetched again", async () => {
    const { appState, deps } = setup({ currentView: "train", trainMode: "smart", smart: { prompt: {} } });
    await createTrainHome(deps).leaveToHome();
    expect(appState.smart).toBeNull();
    expect(doc.getElementById("view-train").dataset.trainScreen).toBe("home");
    expect(deps.resetTrainBoardIdle).toHaveBeenCalled();
    await vi.waitFor(() => expect(deps.api).toHaveBeenCalledWith(expect.stringContaining("/api/train/smart/summary?mixed=true&preview=true")));
  });

  it("keeps a live game when the player says no", async () => {
    const play = { active: true, history: ["e2e4"] };
    const { appState, deps } = setup({ currentView: "train", trainMode: "play", play, trainEntryVersion: 4 });
    const flush = vi.fn(async () => true); provideApp({ persistence: { flushTrainSync: flush } });
    deps.confirmAbandonGame.mockResolvedValueOnce(false);
    await createTrainHome(deps).leaveToHome();
    expect(appState.play).toBe(play);
    expect(appState.trainEntryVersion).toBe(4); expect(flush).not.toHaveBeenCalled(); expect(deps.resetTrainBoardIdle).not.toHaveBeenCalled();
  });

  it("invalidates a pending start and drops its scoped route", async () => {
    const { appState, deps } = setup({ currentView: "train", trainMode: "smart", trainStarting: true, trainStartToken: {},
      trainEntryVersion: 4, trainPendingRoute: { repertoireId: "r1", trainMode: "smart" } });
    await createTrainHome(deps).leaveToHome();
    expect(appState.trainEntryVersion).toBe(5);
    expect(appState.trainPendingRoute).toBeUndefined();
    expect(appState.trainStarting).toBe(false);
    expect(doc.getElementById("view-train").dataset.trainScreen).toBe("home");
  });
});

describe("the Due row", () => {
  it("keeps Home as one skeleton while the repertoire listing is still unknown", async () => {
    const { deps } = setup({ repertoireList: [], sharedRepertoireList: [], repertoireListGeneration: -1 });
    await createTrainHome(deps).paintTrainHome();
    expect(deps.api).not.toHaveBeenCalled();
    expect(doc.getElementById("train-home").classList.contains("is-loading")).toBe(true);
    expect(doc.getElementById("start-train").classList.contains("skeleton-control")).toBe(true);
    expect(doc.getElementById("start-train").getAttribute("inert")).toBe("");
    expect(doc.getElementById("start-train").textContent).not.toBe("Open Library");
    expect(doc.getElementById("train-due-next").hidden).not.toBe(false);
  });

  it("uses the remembered preview shape while the listing is still unknown", async () => {
    const { deps } = setup({ repertoireList: [], sharedRepertoireList: [], repertoireListGeneration: -1 });
    rememberTrainPreviewShape("u1", null, { outlook: "none", upcoming: 2 });
    await createTrainHome(deps).paintTrainHome();
    expect(deps.api).not.toHaveBeenCalled();
    expect(doc.getElementById("train-outlook").hidden).toBe(true);
    expect(String(doc.getElementById("train-due-next").innerHTML).match(/train-due-line/g)).toHaveLength(2);
    expect(doc.getElementById("train-home").classList.contains("is-loading")).toBe(true);
  });

  it("paints the remembered preview shape as soon as the options load starts", async () => {
    const { deps } = setup({ repertoireList: [], sharedRepertoireList: [], repertoireListGeneration: -1 });
    rememberTrainPreviewShape("u1", null, { outlook: "none", upcoming: 2, mixed: true });
    const pending = loadTrainRepertoireOptions();
    expect(String(doc.getElementById("train-due-next").innerHTML).match(/train-due-rep/g)).toHaveLength(2);
    expect(doc.getElementById("train-outlook").hidden).toBe(true);
    await pending;
    expect(deps.api).toHaveBeenCalledWith("/api/repertoires");
  });

  it("does not let an older shared options response overwrite a newer refresh", async () => {
    const { appState, deps } = setup({ repertoireList: [], sharedRepertoireList: [], repertoireListGeneration: -1 });
    let resolveOld;
    let listingCalls = 0;
    const oldPayload = { repertoires: [{ id: "old", name: "Old repertoire", color: "white", is_active: true }], shared: [] };
    const newPayload = { repertoires: [{ id: "new", name: "New repertoire", color: "white", is_active: true }], shared: [] };
    deps.api.mockImplementation((url) => {
      if (url === "/api/repertoires") {
        listingCalls += 1;
        return listingCalls === 1 ? new Promise((done) => { resolveOld = done; }) : Promise.resolve(newPayload);
      }
      return Promise.resolve({ next_session: { targets: 1, cards: 1, new: 1 }, outlook: { now: 1, today: 1, week: 1 } });
    });
    const load = loadTrainRepertoireOptions();
    await refreshRepertoireListing(deps.api, "u1", 7).then((payload) => {
      appState.repertoireList = payload.repertoires || [];
      appState.sharedRepertoireList = payload.shared || [];
      appState.repertoireListGeneration = appState.ownerGeneration || 0;
    });
    expect(appState.repertoireList[0].id).toBe("new");
    resolveOld(oldPayload);
    await load;
    expect(appState.repertoireList[0].id).toBe("new");
  });

  it("does not let a redirected refresh overwrite a newer Train listing", async () => {
    const { appState, deps } = setup({ repertoireList: [], sharedRepertoireList: [], repertoireListGeneration: -1 });
    const oldRead = new Promise(() => {});
    let resolveRefresh;
    const renamedPayload = { repertoires: [{ id: "r1", name: "Audit renamed opening", color: "white", is_active: true }], shared: [] };
    const stalePayload = { repertoires: [{ id: "r1", name: "Open games — UX branches", color: "white", is_active: true }], shared: [] };
    let listingCalls = 0;
    deps.api.mockImplementation((url) => {
      if (url === "/api/repertoires") {
        listingCalls += 1;
        if (listingCalls === 1) return oldRead;
        if (listingCalls === 2) return new Promise((done) => { resolveRefresh = done; });
        return Promise.resolve(renamedPayload);
      }
      return Promise.resolve({ next_session: { targets: 1, cards: 1, new: 1 }, outlook: { now: 1, today: 1, week: 1 } });
    });
    const initialLoad = loadTrainRepertoireOptions();
    const refresh = refreshRepertoireListing(deps.api, "u1", 7);
    expect(listingCalls).toBe(2);
    const newerLoad = loadTrainRepertoireOptions();
    await newerLoad;
    expect(appState.repertoireList[0].name).toBe("Audit renamed opening");
    resolveRefresh(stalePayload);
    await initialLoad;
    await refresh.catch(() => {});
    expect(appState.repertoireList[0].name).toBe("Audit renamed opening");
  });

  it("does not write a listing issued for a prior owner generation", async () => {
    const { appState, deps } = setup({ repertoireList: [], sharedRepertoireList: [], repertoireListGeneration: -1 });
    let resolveOld;
    deps.api.mockImplementation((url) => {
      if (url === "/api/repertoires") return new Promise((done) => { resolveOld = done; });
      return Promise.resolve({ next_session: { targets: 1, cards: 1, new: 1 }, outlook: { now: 1, today: 1, week: 1 } });
    });
    const load = loadTrainRepertoireOptions();
    appState.accountUserId = "u2";
    appState.ownerGeneration = 8;
    resolveOld({ repertoires: [{ id: "a-only", name: "A account repertoire", color: "white", is_active: true }], shared: [] });
    await load;
    expect(appState.repertoireList.some((rep) => rep.id === "a-only")).toBe(false);
    expect(appState.repertoireListGeneration).not.toBe(8);
  });

  it("keeps Maia Practice usable while the first listing load is pending", async () => {
    const { deps } = setup({ repertoireList: [], sharedRepertoireList: [], repertoireListGeneration: -1, playBook: "maia" });
    const pending = loadTrainRepertoireOptions();
    await createTrainHome(deps).paintTrainHome();
    expect(doc.getElementById("start-play").getAttribute("inert")).toBeNull();
    expect(doc.getElementById("start-rehearse").getAttribute("inert")).toBe("");
    await pending;
  });

  it("turns a preview 401 into a sign-in action instead of a live Start", async () => {
    const { deps } = setup();
    deps.api.mockImplementation((url) => url === "/api/repertoires" ? Promise.resolve({ repertoires: [{ id: "r1", name: "Italian", color: "white", is_active: true }], shared: [] }) : Promise.reject(Object.assign(new Error("unauthorized"), { status: 401, authRequired: true })));
    await loadTrainRepertoireOptions();
    await createTrainHome(deps).paintTrainHome();
    expect(doc.getElementById("start-train").textContent).toBe("Sign in to train");
    expect(doc.getElementById("start-train").dataset.action).toBe("signin");
  });

  it("marks a successful options load for this owner generation", async () => {
    const { appState, deps } = setup({ repertoireList: [], sharedRepertoireList: [], repertoireListGeneration: -1 });
    deps.api.mockResolvedValueOnce({ repertoires: [{ id: "r9", name: "Sicilian" }], shared: [] });
    await loadTrainRepertoireOptions();
    expect(appState.repertoireListGeneration).toBe(appState.ownerGeneration);
    expect(appState.trainRepertoireOptionsError).toBe("");
    expect(appState.repertoireList[0].name).toBe("Sicilian");
  });

  it("keeps the listing unknown but honest when options fail", async () => {
    const { appState, deps } = setup({ repertoireList: [], sharedRepertoireList: [], repertoireListGeneration: -1 });
    deps.api.mockRejectedValueOnce(new Error("network down"));
    await loadTrainRepertoireOptions();
    expect(appState.repertoireListGeneration).toBe(-1);
    expect(appState.trainRepertoireOptionsError).toBe("network down");
  });

  it("ends a listing failure as a retryable error without locking Practice", async () => {
    const { deps } = setup({ repertoireList: [], sharedRepertoireList: [], repertoireListGeneration: -1, trainRepertoireOptionsError: "network down" });
    await createTrainHome(deps).paintTrainHome();
    expect(deps.api).not.toHaveBeenCalled();
    expect(doc.getElementById("train-home").getAttribute("aria-busy")).toBeNull();
    expect(doc.getElementById("train-outlook").getAttribute("aria-busy")).toBe("false");
    expect(String(doc.getElementById("train-due-next").innerHTML)).not.toContain("skeleton-text");
    expect(doc.getElementById("train-due-next").hidden).toBe(true);
    expect(doc.getElementById("start-rehearse").disabled).toBe(true);
    expect(doc.getElementById("start-play").disabled).toBe(false);
    expect(doc.getElementById("start-play").getAttribute("inert")).toBeNull();
    expect(doc.getElementById("train-due-retry").hidden).toBe(false);
    let listResolve;
    deps.api.mockImplementation((url) => url === "/api/repertoires" ? new Promise((done) => { listResolve = done; }) : new Promise(() => {}));
    doc.getElementById("train-due-retry").click();
    expect(doc.getElementById("train-due-retry").hidden).toBe(true);
    doc.getElementById("train-due-retry").click();
    expect(deps.api.mock.calls.filter(([url]) => url === "/api/repertoires")).toHaveLength(1);
    expect(doc.getElementById("start-play").getAttribute("inert")).toBeNull();
    expect(doc.getElementById("start-rehearse").getAttribute("inert")).toBe("");
    listResolve({ repertoires: [{ id: "r1", name: "Italian", color: "white", is_active: true }], shared: [] });
    await vi.waitFor(() => expect(deps.api.mock.calls.some(([url]) => String(url).startsWith("/api/train/smart/summary"))).toBe(true));
    expect(doc.getElementById("train-home").getAttribute("aria-busy")).toBeNull();
    expect(doc.getElementById("start-rehearse").getAttribute("inert")).toBeNull();
    expect(doc.getElementById("start-play").getAttribute("inert")).toBeNull();
    expect(doc.getElementById("train-due-scope").getAttribute("inert")).toBeNull();
  });

  it("holds its loaded shape while the first preview is pending", async () => {
    trainRowError("smart", "");
    const { deps } = setup();
    deps.playerDayQuery.mockReturnValue("local_date=2099-01-01&utc_offset=0");
    let resolve;
    deps.api.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const pending = createTrainHome(deps).paintTrainHome();
    expect(doc.getElementById("start-train").textContent).toBe("Start");
    expect(doc.getElementById("start-train").dataset.action).toBe("start");
    expect(doc.getElementById("start-train").getAttribute("inert")).toBe("");
    expect(doc.getElementById("start-train").classList.contains("skeleton-control")).toBe(true);
    expect(doc.getElementById("train-due-scope").getAttribute("inert")).toBeNull();
    expect(doc.getElementById("train-due-scope").disabled).toBe(false);
    expect(doc.getElementById("train-home").getAttribute("aria-busy")).toBeNull();
    expect(doc.getElementById("start-rehearse").getAttribute("inert")).toBeNull();
    expect(doc.getElementById("start-play").getAttribute("inert")).toBeNull();
    expect(doc.getElementById("train-outlook").hidden).toBe(false);
    expect(String(doc.getElementById("train-outlook").innerHTML)).toContain("skeleton-text");
    expect(String(doc.getElementById("train-due-meta").innerHTML)).toContain("skeleton-text");
    expect(String(doc.getElementById("train-due-next").innerHTML)).toContain("skeleton-text");
    expect(String(doc.getElementById("train-due-next").innerHTML)).not.toContain("train-due-rep");
    expect(doc.getElementById("train-due-next").hidden).toBe(false);
    expect(doc.getElementById("train-due-next").getAttribute("aria-busy")).toBe("true");
    resolve({ next_session: { targets: 3, cards: 3, new: 3, upcoming: [] }, outlook: { now: 1, today: 2, week: 5 } });
    await pending;
    expect(doc.getElementById("start-train").disabled).toBe(false);
    expect(doc.getElementById("start-train").getAttribute("inert")).toBeNull();
    expect(doc.getElementById("start-train").classList.contains("skeleton-control")).toBe(false);
    expect(doc.getElementById("train-home").getAttribute("aria-busy")).toBeNull();
    expect(doc.getElementById("train-due-meta").textContent).toBe("3 moves");
    expect(doc.getElementById("train-outlook").hidden).toBe(false);
    expect(doc.getElementById("train-due-next").hidden).toBe(true);
    expect(String(doc.getElementById("train-outlook").innerHTML)).not.toContain("skeleton-text");
  });

  it("reuses and refreshes the remembered preview shape", async () => {
    trainRowError("smart", "");
    const { deps } = setup();
    deps.playerDayQuery.mockReturnValue("local_date=2099-01-01&utc_offset=0");
    rememberTrainPreviewShape("u1", null, { outlook: "none", upcoming: 2 });
    let resolve;
    deps.api.mockImplementation(() => new Promise((done) => { resolve = done; }));
    const pending = createTrainHome(deps).paintTrainHome();
    expect(doc.getElementById("train-outlook").hidden).toBe(true);
    expect(doc.getElementById("train-due-next").hidden).toBe(false);
    expect(String(doc.getElementById("train-due-next").innerHTML).match(/train-due-line/g)).toHaveLength(2);
    resolve({ next_session: { targets: 1, cards: 1, new: 0, upcoming: [{ repertoire_id: "r1", kind: "reinforce", repertoire_name: "Italian", color: "white", line: ["e4", "e5"] }] }, outlook: null });
    await pending;
    expect(readTrainPreviewShape("u1", null)).toEqual({ outlook: "none", upcoming: 1, mixed: false });
    expect(String(doc.getElementById("train-due-next").innerHTML).match(/train-due-line/g)).toHaveLength(1);
    localStorage.removeItem("prepforge.train-preview-shape.u1.mixed");
  });

  it("ignores a late preview after the Due scope changes", async () => {
    const { appState, deps } = setup({ trainScope: { repertoireId: "r1", label: "Italian" } });
    deps.playerDayQuery.mockReturnValue("local_date=2099-01-04&utc_offset=0");
    const pending = new Map();
    deps.api.mockImplementation((url) => new Promise((resolve) => pending.set(url, resolve)));
    const home = createTrainHome(deps);
    const first = home.paintTrainHome();
    appState.trainScope = { repertoireId: "r2", label: "Sicilian" };
    const second = home.paintTrainHome();
    const [firstUrl, secondUrl] = [...pending.keys()];
    pending.get(firstUrl)({ next_session: { targets: 1, cards: 1 }, outlook: { now: 1, today: 1, week: 1 } });
    await first;
    expect(String(doc.getElementById("train-outlook").innerHTML)).toContain("skeleton-text");
    pending.get(secondUrl)({ next_session: { targets: 2, cards: 2 }, outlook: { now: 2, today: 2, week: 2 } });
    await second;
    expect(doc.getElementById("train-due-meta").textContent).toBe("2 moves");
    expect(String(doc.getElementById("train-outlook").innerHTML)).toContain("<b>2</b>");
  });

  it("uses the row error on failure and renders zero without placeholder rows", async () => {
    trainRowError("smart", "");
    const { deps } = setup();
    deps.playerDayQuery.mockReturnValue("local_date=2099-01-02&utc_offset=0");
    deps.api.mockRejectedValueOnce(new Error("offline"));
    await createTrainHome(deps).paintTrainHome();
    expect(doc.getElementById("train-due-error").textContent).toContain("Couldn't load the queue");
    expect(["train-due-retry", "train-outlook"].map((id) => doc.getElementById(id).hidden)).toEqual([false, true]);
    trainRowError("smart", "");
    const zero = setup();
    zero.deps.playerDayQuery.mockReturnValue("local_date=2099-01-03&utc_offset=0");
    zero.deps.api.mockResolvedValueOnce({ next_session: { cards: 0 }, outlook: { now: 0, today: 0, week: 0, next: null } });
    await createTrainHome(zero.deps).paintTrainHome();
    expect(doc.getElementById("start-train").dataset.action).toBe("build");
    expect(doc.getElementById("train-due-meta").textContent).toBe("Nothing due");
    expect(doc.getElementById("train-outlook").hidden).toBe(true);
    expect(doc.getElementById("train-due-next").hidden).toBe(true);
  });

  it("never shows the queue load error to a guest or expired session", async () => {
    trainRowError("smart", "");
    const { appState, deps } = setup();
    deps.playerDayQuery.mockReturnValue("local_date=2099-01-05&utc_offset=0");
    deps.api.mockImplementationOnce(async () => {
      appState.sessionExpired = true;
      const err = new Error("Authentication required");
      err.status = 401;
      throw err;
    });
    const home = createTrainHome(deps);
    await home.paintTrainHome();
    expect(doc.getElementById("train-due-error").hidden).toBe(true);
    expect(doc.getElementById("train-due-error").textContent).toBe("");
    expect(doc.getElementById("start-train").textContent).toBe("Sign in to train");
    expect(doc.getElementById("start-train").dataset.action).toBe("signin");

    appState.signedIn = false;
    appState.sessionExpired = false;
    await home.paintTrainHome();
    expect(doc.getElementById("train-due-error").hidden).toBe(true);
  });

  it("names the action that fits the account", () => {
    expect(dueStartState(null, { expired: true, hasRepertoire: false })).toEqual({ label: "Sign in to train", action: "signin" });
    expect(dueStartState(null, { hasRepertoire: false })).toEqual({ label: "Choose an opening", action: "library" });
    expect(dueStartState({ cards: 0 }, { hasRepertoire: true })).toEqual({ label: "Open Repertoire", action: "build" });
    expect(dueStartState({ cards: 5 }, { hasRepertoire: true })).toEqual({ label: "Start", action: "start" });
  });

  it("says Resume for an unfinished queue of this scope, and the row's line counts what is left", () => {
    expect(dueStartState({ cards: 5, resumed: true, targets: 3 }, { hasRepertoire: true }).label).toBe("Resume");
    expect(dueMeta({ cards: 5, resumed: true, targets: 3 })).toBe("3 moves left");
    expect(dueMeta({ cards: 5, resumed: true, targets: 1 })).toBe("1 move left");
  });

  it("the Due row's line is the session's size, not the outlook's counts again", () => {
    expect(dueMeta({ targets: 4, cards: 4, weak: 1, due: 1, new: 1, polish: 1 })).toBe("4 moves");
    expect(dueMeta({ targets: 1, cards: 1 })).toBe("1 move");
    expect(dueMeta({ cards: 0 })).toBe("Nothing due");
    expect(dueMeta(null)).toBe("");
  });

  it("the outlook leads with what is due now, then the two horizons behind it", () => {
    const out = String(outlookHtml({ now: 1, today: 4, week: 9 }));
    expect(out).toContain('<span class="train-outlook-lead"><b>1</b> due now</span>');
    expect(out).toContain("4 by tonight · 9 this week");
    // A horizon that adds nothing is not said: one figure, then silence.
    expect(String(outlookHtml({ now: 2, today: 2, week: 2 }))).not.toContain("train-outlook-rest");
    expect(String(outlookHtml(null))).toBe("");
    expect(outlookShape({ now: 1, today: 4, week: 9 })).toBe("lead-rest");
    expect(outlookShape({ now: 2, today: 2, week: 2 })).toBe("lead");
    expect(outlookShape(null)).toBe("none");
  });

  it("nothing due is one quiet line naming the next review, not three zeros", () => {
    const now = Date.parse("2026-10-22T12:00:00Z");
    const quiet = String(outlookHtml({ now: 0, today: 0, week: 0, next: "2026-10-31T12:00:00Z" }, now));
    expect(quiet).not.toContain("train-outlook-cell");
    expect(quiet).toContain("Nothing due · next in 9 days");
    expect(String(outlookHtml({ now: 0, today: 0, week: 0, next: null }, now))).toBe("");
    expect(outlookShape({ now: 0, today: 0, week: 0, next: "2026-10-31T12:00:00Z" })).toBe("quiet");
    expect(dueIn("2026-10-22T12:40:00Z", now)).toBe("in 40 min");
    expect(dueIn("2026-10-23T11:00:00Z", now)).toBe("in 23 h");
    expect(dueIn("2026-10-23T13:00:00Z", now)).toBe("tomorrow");
  });
});

describe("the Result", () => {
  it("drops the mixed Due URL as soon as its Result is shown", () => {
    const { appState } = setup({ currentView: "train", trainMode: "smart", smart: { mixed: true, prompt: null } });
    let hash = formatWorkspaceHash(workspaceLocationFromState(appState));
    expect(hash).toBe("#/train?mode=smart");
    provideApp({ shell: { syncWorkspaceUrl: () => { hash = formatWorkspaceHash(workspaceLocationFromState(appState)); } } });
    showTrainResult({ mode: "smart", title: "Queue complete", cells: [] });
    expect(hash).toBe("#/train");
    expect(appState.smart).not.toBeNull();
  });

  it("Recent lists the runs before this one, never the run on the card", () => {
    const store = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k),
    });
    setup();
    const run = (id, at) => ({ id, mode: "smart", blitz: false, repertoires: ["Italian"], startedAt: at, finishedAt: at, cards: 4, correct: 3, mistakes: 1, skipped: 0, learned: 0 });
    saveRun("u1", run("old", "2026-10-21T10:00:00Z"));
    saveRun("u1", run("just-now", "2026-10-22T10:00:00Z"));
    showTrainResult({ mode: "smart", title: "Queue complete", cells: [], runId: "just-now" });
    const recent = doc.getElementById("train-recent");
    expect(recent.hidden).toBe(false);
    expect(String(recent.innerHTML).match(/train-recent-row/g)).toHaveLength(1);
  });
});

describe("leaving a mixed Due queue for Practice", () => {
  it.each([true, false])("clears the URL on Train even with autostart=%s", async autostart => {
    const { appState, deps } = setup({ currentView: "train", trainMode: "smart", smart: { mixed: true, prompt: {} } });
    let hash = formatWorkspaceHash(workspaceLocationFromState(appState));
    expect(hash).toBe("#/train?mode=smart");
    provideApp({ shell: { syncWorkspaceUrl: () => { hash = formatWorkspaceHash(workspaceLocationFromState(appState)); } } });
    deps.startPlaySessionTracked.mockImplementationOnce(() => {
      expect(hash).toBe("#/train");
      return false;
    });
    await createTrainHome(deps).openTrain({ mode: "play", autostart });
    expect(hash).toBe("#/train");
    expect(appState.smart).toBeNull();
    expect(deps.switchView).not.toHaveBeenCalled();
    expect(deps.startPlaySessionTracked).toHaveBeenCalledTimes(autostart ? 1 : 0);
  });
});

describe("the practice opponent", () => {
  it("falls back to Maia when the picked book cannot play for this account", () => {
    const { appState } = setup({ playBook: "explorer" });
    expect(playBook()).toBe("maia");
    appState.lichessUsername = "me";
    expect(playBook()).toBe("explorer");
  });
});
