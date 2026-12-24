import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDashboardView } from "./dashboard.js";
import { acceptRepertoireListing, fetchRepertoireListing } from "../repertoire-listing.js";
import { asSlices } from "../state/as-slices.fixture.js";

// The Library's first read: the Today strip's counts and queue line, and the
// opening start that replaces the page while there is nothing in it.

function makeContainer() {
  return {
    children: [],
    get innerHTML() { return this._html ?? ""; }, set innerHTML(value) { this._html = String(value); },
    querySelectorAll: vi.fn(() => []),
    addEventListener: vi.fn(),
    setAttribute: vi.fn(),
    removeAttribute: vi.fn(),
  };
}

describe("dashboard first read", () => {
  let appState;
  let elements;
  let container;
  let todayCard;
  let showStart;
  let api;
  let goToView;
  let view;

  const dashboardPayload = (extra = {}) => ({
    streak: { current: 0, best: 0, trained_today: false },
    due_reviews: 0,
    due_soon: 0,
    games: 0,
    repertoires: 0,
    training_sessions: 0,
    ...extra,
  });
  const mockDashboard = (extra, repertoires = []) =>
    api.mockImplementation(async (url) =>
      String(url).startsWith("/api/dashboard") ? dashboardPayload(extra) : { repertoires },
    );

  beforeEach(() => {
    container = makeContainer();
    todayCard = {
      hidden: true,
      get innerHTML() { return this._html ?? ""; }, set innerHTML(value) { this._html = String(value); },
      querySelectorAll: vi.fn(() => []),
      querySelector: vi.fn(() => null),
      addEventListener: vi.fn(),
    };
    elements = new Map([
      ["dashboard-repertoires", container],
      ["dashboard-today", todayCard],
    ]);
    globalThis.document = {
      // "dashboard-train-now" only exists after renderDashboardToday writes the
      // card innerHTML — simulate that dynamic lookup with a permissive stub.
      getElementById: (id) => elements.get(id) || (id === "dashboard-train-now" ? { addEventListener: vi.fn() } : null),
      querySelector: () => null,
    };

    api = vi.fn(async (url) => {
      if (String(url).startsWith("/api/dashboard")) {
        return {
          streak: { current: 0, best: 0, trained_today: false },
          due_reviews: 0,
          due_soon: 0,
          games: 0,
          repertoires: 0,
          training_sessions: 0,
        };
      }
      return { repertoires: [] };
    });

    const noop = vi.fn();
    goToView = vi.fn();
    showStart = vi.fn();
    appState = { signedIn: true, teams: [], pendingRepDeletes: new Set(), lichessAccounts: [] };
    view = createDashboardView({
      ...asSlices(appState), 
      api,
      postJson: noop,
      setStatus: noop,
      localDateString: () => "2026-09-25",
      openTrain: noop,
      editRepertoire: noop,
      openRepertoireContextMenu: noop,
      createRepertoirePrompt: noop,
      hydrateBuild: noop,
      showInputModal: noop,
      promptImportRepertoireFromPgn: noop,
      ensureSession: async () => true,
      goToView,
      showStart,
    });
  });

  afterEach(() => {
    delete globalThis.document;
  });

  it.each([0, 8])("an account with no repertoire gets the opening start, whatever it trained before (%i sessions)", async (sessions) => {
    mockDashboard({ repertoires: 0, training_sessions: sessions });
    await view.loadDashboard();
    expect(showStart).toHaveBeenLastCalledWith(true);
    expect(todayCard.hidden).toBe(true);
  });

  it("brings the strip and the list in as soon as the first repertoire is listed", async () => {
    await view.loadDashboard();
    api.mockResolvedValue({ repertoires: [{ id: "rep-1", name: "e4", color: "white", is_active: true, health: { untrained: 3 } }] });
    await view.loadDashboardRepertoires();
    expect(showStart).toHaveBeenLastCalledWith(false);
    expect(todayCard.hidden).toBe(false);
    expect(String(todayCard.innerHTML)).toContain("3 new moves to learn");
  });

  it("shows a streak only once there has been one", async () => {
    const rep = [{ id: "rep-1", name: "e4", color: "white", is_active: true, health: { untrained: 3 } }];
    mockDashboard({ repertoires: 1 }, rep);
    await view.loadDashboard();
    expect(String(todayCard.innerHTML)).not.toContain("day streak");
    mockDashboard({ repertoires: 1, streak: { current: 0, best: 4, trained_today: false } }, rep);
    await view.loadDashboard();
    expect(String(todayCard.innerHTML)).toContain("day streak");
  });

  it("the signed-out Library is the opening start, without any API call", () => {
    view.renderSignedOut();
    expect(api).not.toHaveBeenCalled();
    expect(showStart).toHaveBeenLastCalledWith(true);
    expect(todayCard.hidden).toBe(true);
  });

  it("counts saved analyses, not Lichess games", async () => {
    mockDashboard({ games: 3 }, [{ id: "rep-1", name: "e4", color: "white", is_active: true, health: null }]);
    await view.loadDashboard();
    const counts = String(todayCard.innerHTML);
    expect(counts).toContain("<b>3</b> analyses");
    expect(counts).not.toContain("<b>3</b> games");
    expect(counts).toContain('title="Saved analyses, repertoires and training sessions"');
  });

  it("lists received shares beside own repertoires", async () => {
    api.mockImplementation(async (url) =>
      String(url).startsWith("/api/dashboard")
        ? dashboardPayload({ repertoires: 1 })
        : { repertoires: [{ id: "rep-1", name: "e4", color: "white", is_active: true, health: null }], shared: [{ id: "team-1", name: "Coach Sicilian", color: "black" }] },
    );
    await view.loadDashboard();
    const listing = String(container.innerHTML);
    expect(listing).toContain('data-repertoire-id="rep-1"');
    expect(listing).toContain('data-repertoire-id="team-1"');
    expect(listing).toMatch(/data-repertoire-id="team-1" data-shared="1"/);
  });

  it("Today strip separates clear reviews from new moves still to learn (P1-4)", async () => {
    mockDashboard(
      { repertoires: 1, streak: { current: 2, best: 2, trained_today: true } },
      [
        { id: "rep-1", name: "anti caro", color: "black", is_active: true, health: { untrained: 41, due: 0, weak: 0, mastery_pct: 0 } },
        { id: "rep-2", name: "off", color: "white", is_active: false, health: { untrained: 9 } },
      ],
    );
    await view.loadDashboard();
    expect(String(todayCard.innerHTML)).toContain('<p class="today-queue">41 new moves to learn</p>');
    expect(String(todayCard.innerHTML)).not.toContain("Queue is clear");
    expect(String(todayCard.innerHTML)).toContain("Learn new moves");
  });

  it("Today strip does not call reviews clear while a weak spot waits (UX 2026-10-01 P1-1)", async () => {
    mockDashboard({ repertoires: 1, due_reviews: 0 }, [
      { id: "rep-1", name: "anti caro", color: "white", is_active: true, health: { untrained: 33, due: 0, weak: 1 } },
      { id: "rep-2", name: "off", color: "white", is_active: false, health: { untrained: 0, weak: 4 } },
    ]);
    await view.loadDashboard();
    expect(String(todayCard.innerHTML)).not.toContain("Reviews clear");
    expect(String(todayCard.innerHTML)).not.toContain("Queue is clear");
    expect(String(todayCard.innerHTML)).toContain('<p class="today-queue">1 weak spot to review</p>');
    expect(String(todayCard.innerHTML)).toContain("33 new moves");
    expect(String(todayCard.innerHTML)).not.toContain("Learn new moves");
  });

  it("keeps Train once the account has a repertoire", async () => {
    mockDashboard({ repertoires: 1 }, [
      { id: "rep-1", name: "e4", color: "white", is_active: false, health: { untrained: 0, due: 0 } },
    ]);
    await view.loadDashboard();
    expect(String(todayCard.innerHTML)).toContain("dashboard-train-now");
  });

  it("turns the first-run action into Train when a created repertoire reaches an early listing", async () => {
    // The listing refresh can land before /api/dashboard; the strip must not
    // keep offering New repertoire after the first one exists.
    api.mockImplementation(async (url) => (String(url).startsWith("/api/dashboard")
      ? dashboardPayload({ repertoires: 1 })
      : { repertoires: [{ id: "rep-1", name: "e4", color: "white", is_active: true, health: null }] }));
    let release;
    const dashboardRead = new Promise((resolve) => { release = resolve; });
    api.mockImplementationOnce(() => dashboardRead);
    const load = view.loadDashboard();
    await vi.waitFor(() => expect(String(todayCard.innerHTML)).toBe(""));
    release(dashboardPayload({ repertoires: 1 }));
    await load;
    expect(String(todayCard.innerHTML)).toContain("dashboard-train-now");
    expect(String(todayCard.innerHTML)).not.toContain('data-lib-action="new"');
  });

  it("the Today strip counts an unopened repertoire's moves as unknown, not zero", async () => {
    // The coverage badge is written the first time a repertoire is opened or
    // trained. Until then the listing knows nothing about it, so the strip
    // must not claim a clear queue beside a row that says "no moves trained
    // yet" - the queue holds that repertoire's whole tree.
    mockDashboard({ repertoires: 1, due_reviews: 0, due_soon: 0 }, [
      { id: "rep-1", name: "imported", color: "black", is_active: true, health: null },
    ]);
    await view.loadDashboard();
    const today = String(todayCard.innerHTML);
    expect(today).toContain("1 repertoire not opened yet");
    expect(today).not.toContain("Queue is clear");
    // There is a repertoire to train, so Train stays the action.
    expect(today).toContain("dashboard-train-now");
  });

  it("an unopened repertoire does not hide the moves of the other ones", async () => {
    mockDashboard({ repertoires: 2, due_reviews: 0, due_soon: 0 }, [
      { id: "rep-1", name: "known", color: "white", is_active: true, health: { untrained: 7, due: 0, weak: 0 } },
      { id: "rep-2", name: "imported", color: "black", is_active: true, health: null },
    ]);
    await view.loadDashboard();
    const today = String(todayCard.innerHTML);
    expect(today).toContain("1 repertoire not opened yet");
    expect(today).toContain("7 new moves");
    expect(today).not.toContain("Queue is clear");
  });

  it("a disabled repertoire is not counted as an unopened one", async () => {
    mockDashboard({ repertoires: 1, due_reviews: 0, due_soon: 0 }, [
      { id: "rep-1", name: "off", color: "white", is_active: false, health: null },
    ]);
    await view.loadDashboard();
    const today = String(todayCard.innerHTML);
    expect(today).not.toContain("not opened yet");
    expect(today).toContain("Queue is clear");
  });

  it("Today strip only says the queue is clear when nothing is due or new", async () => {
    mockDashboard({ repertoires: 1 }, [
      { id: "rep-1", name: "e4", color: "white", is_active: true, health: { untrained: 0, due: 0 } },
    ]);
    await view.loadDashboard();
    expect(String(todayCard.innerHTML)).toContain("Queue is clear");
    expect(String(todayCard.innerHTML)).toMatch(/data-testid="dashboard-train-now">Train</);
  });

  it("due reviews stay the headline, with new moves as a secondary count", async () => {
    mockDashboard({ repertoires: 1, due_reviews: 3 }, [
      { id: "rep-1", name: "e4", color: "white", is_active: true, health: { untrained: 5, due: 3 } },
    ]);
    await view.loadDashboard();
    expect(String(todayCard.innerHTML)).toContain('<p class="today-queue">3 due now</p>');
    expect(String(todayCard.innerHTML)).toContain("5 new moves");
    expect(String(todayCard.innerHTML)).toMatch(/data-testid="dashboard-train-now">Train</);
  });

  it("counts repertoires from the listing, so create and delete reach the Today counts", async () => {
    const rep = (id) => ({ id, name: id, color: "white", is_active: true, health: null });
    mockDashboard({ repertoires: 2 }, [rep("rep-1"), rep("rep-2")]);
    await view.loadDashboard();
    expect(String(todayCard.innerHTML)).toContain("<b>2</b> repertoires");

    // Create / import / delete end in a listing refresh and never re-read
    // /api/dashboard, so the count has to come from that listing.
    api.mockResolvedValue({ repertoires: [rep("rep-1"), rep("rep-2"), rep("rep-3")] });
    await view.loadDashboardRepertoires();
    expect(String(todayCard.innerHTML)).toContain("<b>3</b> repertoires");

    api.mockResolvedValue({ repertoires: [] });
    await view.loadDashboardRepertoires();
    // Nothing left to count: the strip goes with the last repertoire.
    expect(todayCard.hidden).toBe(true);
  });

  it("uses singular labels when a lifetime count is one", async () => {
    mockDashboard({ games: 1, training_sessions: 1 }, [
      { id: "rep-1", name: "e4", color: "white", is_active: true, health: null },
    ]);
    await view.loadDashboard();
    const counts = String(todayCard.innerHTML);
    expect(counts).toContain("<b>1</b> analysis");
    expect(counts).toContain("<b>1</b> repertoire");
    expect(counts).toContain("<b>1</b> session");
    expect(counts).not.toContain("<b>1</b> analyses");
    expect(counts).not.toContain("<b>1</b> repertoires");
    expect(counts).not.toContain("<b>1</b> sessions");
  });

  it.each(["resolve", "reject"])("ignores an older listing's late %s after a mutation refresh", async (outcome) => {
    mockDashboard({ repertoires: 1 });
    await view.loadDashboard();
    let resolve, reject;
    const oldRequest = new Promise((yes, no) => { resolve = yes; reject = no; });
    const oldRep = { id: "old", name: "Old repertoire", color: "white", health: { weak: 4, untrained: 9 } };
    const newRep = { id: "new", name: "Current repertoire", color: "black", health: { weak: 1, untrained: 2 } };
    appState.teams = [{ id: "team" }];
    api.mockImplementationOnce(() => oldRequest).mockResolvedValue({ repertoires: [newRep] });
    const oldLoad = view.loadDashboardRepertoires();
    await view.loadDashboardRepertoires();
    if (outcome === "resolve") resolve({ repertoires: [oldRep] });
    else reject(new Error("Old load failed"));
    await oldLoad;
    expect(appState.repertoireList).toEqual([newRep]);
    expect(String(container.innerHTML)).toContain("Current repertoire");
    expect(String(container.innerHTML)).not.toContain("Old load failed");
    expect(String(todayCard.innerHTML)).toContain("1 weak spot to review");
    expect(String(todayCard.innerHTML)).toContain("2 new moves");
  });

  it("renders the already adopted listing when a superseded refresh is discarded", async () => {
    let resolveRefresh, resolvePassive;
    const refreshRequest = new Promise((done) => { resolveRefresh = done; });
    const passiveRequest = new Promise((done) => { resolvePassive = done; });
    let listingCalls = 0;
    const renamed = { id: "r1", name: "Renamed opening", color: "white", is_active: true };
    api.mockImplementation((url) => {
      if (String(url).startsWith("/api/dashboard")) return Promise.resolve(dashboardPayload({ repertoires: 1 }));
      if (url === "/api/repertoires") {
        listingCalls += 1;
        return listingCalls === 1 ? refreshRequest : passiveRequest;
      }
      return Promise.resolve({ teams: [] });
    });
    const refresh = view.loadDashboardRepertoires();
    const passive = fetchRepertoireListing(api, appState.accountUserId, appState.ownerGeneration || 0);
    resolvePassive({ repertoires: [renamed], shared: [] });
    expect(acceptRepertoireListing(passive, appState.accountUserId, appState.ownerGeneration || 0)).toBe(true);
    appState.repertoireList = [renamed];
    appState.sharedRepertoireList = [];
    appState.repertoireListGeneration = appState.ownerGeneration || 0;
    resolveRefresh({ repertoires: [{ ...renamed, name: "Old opening" }], shared: [] });
    await refresh;
    expect(String(container.innerHTML)).toContain("Renamed opening");
    expect(String(container.innerHTML)).not.toContain("Old opening");
  });

  it("a full Library load can recover independently of a pending background refresh", async () => {
    let rejectRefresh, resolvePassive;
    const refreshRequest = new Promise((yes, no) => { rejectRefresh = no; });
    const passiveRequest = new Promise((yes) => { resolvePassive = yes; });
    let listingCalls = 0;
    const newRep = { id: "new", name: "New repertoire", color: "white", is_active: true };
    api.mockImplementation((url) => {
      if (String(url).startsWith("/api/dashboard")) return Promise.resolve(dashboardPayload({ repertoires: 1 }));
      if (url === "/api/repertoires") {
        listingCalls += 1;
        return listingCalls === 1 ? refreshRequest : passiveRequest;
      }
      return Promise.resolve({ teams: [] });
    });
    const backgroundRefresh = view.loadDashboardRepertoires();
    const fullLoad = view.loadDashboard();
    await vi.waitFor(() => expect(listingCalls).toBe(2));
    rejectRefresh(new Error("background refresh failed"));
    await expect(backgroundRefresh).resolves.toBe(false);
    resolvePassive({ repertoires: [newRep], shared: [] });
    await fullLoad;
    expect(appState.repertoireList[0].id).toBe("new");
    expect(String(container.innerHTML)).toContain("New repertoire");
  });

  it("does not attach a later Library load to a stale pre-refresh listing", async () => {
    let resolveOld;
    let listingCalls = 0;
    const oldRep = { id: "old", name: "Old repertoire", color: "white", is_active: true };
    const newRep = { id: "new", name: "New repertoire", color: "white", is_active: true };
    api.mockImplementation((url) => {
      if (String(url).startsWith("/api/dashboard")) return Promise.resolve(dashboardPayload({ repertoires: 1 }));
      if (url === "/api/repertoires") {
        listingCalls += 1;
        return listingCalls === 1 ? new Promise((done) => { resolveOld = done; }) : Promise.resolve({ repertoires: [newRep], shared: [] });
      }
      return Promise.resolve({ teams: [] });
    });
    const initialLoad = view.loadDashboard();
    await vi.waitFor(() => expect(listingCalls).toBe(1));
    await view.loadDashboardRepertoires();
    expect(appState.repertoireList[0].id).toBe("new");
    await view.loadDashboardRepertoires();
    expect(listingCalls).toBe(3);
    resolveOld({ repertoires: [oldRep], shared: [] });
    await initialLoad;
    expect(appState.repertoireList[0].id).toBe("new");
    expect(String(container.innerHTML)).toContain("New repertoire");
    expect(String(container.innerHTML)).not.toContain("Old repertoire");
  });

  it("does not restore owner data when a dashboard response lands after sign-out", async () => {
    let resolve;
    api.mockImplementationOnce(() => new Promise((yes) => { resolve = yes; }));
    const load = view.loadDashboard();
    appState.signedIn = false;
    view.renderSignedOut();
    resolve(dashboardPayload({ repertoires: 3, due_reviews: 8 }));
    await load;
    expect(showStart).toHaveBeenLastCalledWith(true);
    expect(todayCard.hidden).toBe(true);
    expect(api).toHaveBeenCalledTimes(3);
  });
});
