import { describe, it, expect } from "vitest";
import { appSource } from "./test-app-source.js";

import {
  activateWorkspaceTab,
  WORKSPACE_VIEWS,
  formatWorkspaceHash,
  parseWorkspaceHash,
  parseWorkspaceLocation,
  serializeWorkspaceLocation,
  workspaceLocationFromState,
} from "./workspace-url.js";

describe("workspace URL codec", () => {
  it("preserves Settings areas when synchronizing a deep link", () => {
    for (const settingsArea of ["account", "appearance", "board", "engine"]) {
      const href = `https://app.example/?join=abc#/settings/${settingsArea}`;
      const loc = parseWorkspaceLocation(href);
      expect(loc.settingsArea).toBe(settingsArea);
      expect(serializeWorkspaceLocation(loc, href)).toBe(`/?join=abc#/settings/${settingsArea}`);
      expect(serializeWorkspaceLocation({ view: "settings" }, href)).toBe(`/?join=abc#/settings/${settingsArea}`);
    }
    expect(formatWorkspaceHash({ view: "settings", settingsArea: "unknown" })).toBe("#/settings");
    expect(formatWorkspaceHash({ view: "analyze", settingsArea: "board" })).toBe("#/analyze");
  });
  it("round-trips every workspace view", () => {
    for (const view of WORKSPACE_VIEWS) {
      const hash = formatWorkspaceHash({
        view,
        replaySection: view === "replay" ? "games" : undefined,
      });
      expect(parseWorkspaceHash(hash)).toEqual({
        view,
        replaySection: view === "replay" ? "games" : null,
        repertoireId: null,
        ply: null,
        node: null,
      });
    }
  });

  it("round-trips view + repertoire + ply", () => {
    const loc = { view: "build", replaySection: null, repertoireId: "rep-42", ply: 12, node: null };
    const hash = formatWorkspaceHash(loc);
    expect(hash).toBe("#/build?rep=rep-42&ply=12");
    expect(parseWorkspaceHash(hash)).toEqual(loc);
  });

  it("finds a round of picked moves again by its id", () => {
    const at = (trainState) => formatWorkspaceHash(workspaceLocationFromState({ view: "train", trainMode: "smart", ...trainState }));
    expect(at({ smart: { sessionId: "s1", picked: true } })).toContain("round=s1");
    expect(at({ smart: { sessionId: "s1" } })).not.toContain("round");
    expect(at({ smart: { sessionId: "s1", picked: true }, trainResult: {} })).not.toContain("round");
    expect(parseWorkspaceHash("#/train?mode=smart&round=s1")).toMatchObject({ view: "train", roundId: "s1" });
    expect(parseWorkspaceHash("#/build?round=s1").roundId).toBeUndefined();
  });

  it("omits ply 0 and empty repertoire", () => {
    expect(formatWorkspaceHash({ view: "build", repertoireId: "", ply: 0 })).toBe(
      "#/build",
    );
  });

  it("falls back unknown views to dashboard", () => {
    expect(parseWorkspaceHash("#/not-a-tab")).toEqual({
      view: "dashboard",
      replaySection: null,
      repertoireId: null,
      ply: null,
      node: null,
    });
    expect(parseWorkspaceHash("#/replay")).toEqual({
      view: "replay",
      replaySection: "games",
      repertoireId: null,
      ply: null,
      node: null,
    });
  });

  it("parses a full href and leaves the search string alone", () => {
    const href = "https://app.example/path?join=abc#/teams?rep=r1";
    expect(parseWorkspaceLocation(href)).toEqual({
      view: "teams",
      replaySection: null,
      repertoireId: "r1",
      ply: null,
      node: null,
    });
    const serialized = serializeWorkspaceLocation(
      { view: "settings" },
      href,
    );
    expect(serialized).toContain("?join=abc");
    expect(serialized).toContain("#/settings");
  });

  it("boots hashless first-open URLs on the dashboard", () => {
    // A fresh first open (including OAuth ?lichess=linked/?signed_in=1
    // returns and plain bookmarks) carries no hash, so the startup route must
    // be the default home view.
    for (const href of [
      "https://app.example/",
      "https://app.example/?lichess=linked",
      "https://app.example/?signed_in=1",
      "https://app.example/?join=abc",
      "https://app.example/?shared=tok",
      "https://app.example/?view=settings",
    ]) {
      expect(parseWorkspaceLocation(href).view).toBe("dashboard");
    }
  });

  it("keeps explicit hash routes after hydration settles", () => {
    // An explicit hash always wins: delayed hydration must leave it alone.
    for (const view of WORKSPACE_VIEWS) {
      expect(parseWorkspaceLocation(`https://app.example/#/${view}`).view).toBe(view);
    }
    expect(parseWorkspaceLocation("https://app.example/?lichess=linked#/analyze").view).toBe(
      "analyze",
    );
    expect(parseWorkspaceLocation("https://app.example/?shared=tok#/build").view).toBe("build");
  });

  it("serialize then parse restores the location", () => {
    const loc = { view: "train", replaySection: null, repertoireId: "abc", ply: null, node: null };
    const href = serializeWorkspaceLocation(loc, "https://x.test/app");
    expect(parseWorkspaceLocation("https://x.test" + href)).toEqual(loc);
  });

  it("reads view, repertoire, and analyze ply from app state", () => {
    // Analyze names only the ply it shows: its coach reads every active
    // repertoire, so a rep= there would just be Build's leftover.
    expect(
      workspaceLocationFromState({
        currentView: "analyze",
        analysisPly: 7,
        build: { repertoire_id: "r9" },
        trainingRepertoireId: "r2",
      }),
    ).toEqual({ view: "analyze", replaySection: null, repertoireId: null, ply: 7, node: null });
    expect(
      workspaceLocationFromState({
        currentView: "build",
        analysisPly: 7,
        trainingRepertoireId: "r2",
      }),
    ).toEqual({ view: "build", replaySection: null, repertoireId: "r2", ply: null, node: null });
  });

  it("names Repertoire's position and Analyze's saved game, and reads both back", () => {
    const build = workspaceLocationFromState({ currentView: "build", build: { repertoire_id: "r2" }, buildNodePath: "e2e4-c7c5" });
    expect(formatWorkspaceHash(build)).toBe("#/build?rep=r2&node=e2e4-c7c5");
    expect(parseWorkspaceHash(formatWorkspaceHash(build))).toEqual(build);
    const analyze = workspaceLocationFromState({ currentView: "analyze", analysisPly: 7, analysis: { game_id: "g1" }, buildNodePath: "e2e4" });
    expect(formatWorkspaceHash(analyze)).toBe("#/analyze?game=g1&ply=7");
    expect(parseWorkspaceHash(formatWorkspaceHash(analyze))).toEqual(analyze);
    // Neither leaks into another page's address.
    expect(formatWorkspaceHash(workspaceLocationFromState({ currentView: "teams", analysis: { game_id: "g1" }, buildNodePath: "e2e4" }))).toBe("#/teams");
  });

  it("names the repertoire Build is loading rather than the tree it replaces", () => {
    expect(
      workspaceLocationFromState({
        currentView: "build",
        buildLoading: true,
        buildLoadTarget: "B",
        build: { repertoire_id: "A" },
        trainingRepertoireId: "A",
      }).repertoireId,
    ).toBe("B");
  });

  it("keeps Build's open repertoire out of an Analyze link", () => {
    // Opening a game from Games lands on Analyze; the URL used to carry the
    // repertoire Build last had open, though no repertoire is involved.
    expect(
      workspaceLocationFromState({
        currentView: "analyze",
        analysisPly: 3,
        build: { repertoire_id: "rep-77" },
      }),
    ).toEqual({ view: "analyze", replaySection: null, repertoireId: null, ply: 3, node: null });
    expect(formatWorkspaceHash({ view: "analyze", ply: 3 })).toBe("#/analyze?ply=3");
  });

  it("names the repertoire Train's queue drills, never the one Build has open", () => {
    // Build's open repertoire is not what Train is set to; writing it here made a
    // plain Train link claim a repertoire the queue was not training.
    expect(
      workspaceLocationFromState({ currentView: "train", build: { repertoire_id: "r9" } }),
    ).toEqual({ view: "train", replaySection: null, repertoireId: null, ply: null, node: null });
    // A mixed queue drills every active repertoire, so it names none.
    expect(
      workspaceLocationFromState({
        currentView: "train",
        build: { repertoire_id: "r9" },
        smart: { mixed: true, repertoireId: "r9" },
      }).repertoireId,
    ).toBeNull();
    expect(
      workspaceLocationFromState({ currentView: "train", smart: { mixed: false, repertoireId: "r2" } })
        .repertoireId,
    ).toBe("r2");
    expect(
      workspaceLocationFromState({ currentView: "train", smart: { repertoireId: "r3", rehearse: true } })
        .repertoireId,
    ).toBe("r3");
  });

  it("does not leak ?rep= into views that don't use a repertoire", () => {
    for (const currentView of ["dashboard", "teams", "settings", "replay"]) {
      const loc = workspaceLocationFromState({ currentView, build: { repertoire_id: "r9" } });
      expect(loc.repertoireId).toBeNull();
      expect(formatWorkspaceHash(loc)).not.toContain("rep=");
    }
  });
  it("pending Train route keeps its scope until the start outcome", () => {
    expect(formatWorkspaceHash(workspaceLocationFromState({ currentView: "train", trainPendingRoute: { repertoireId: "r1", trainMode: "smart" } }))).toBe("#/train?rep=r1&mode=smart");
  });
});

describe("games/scout deep links", () => {
  it("serializes replay + section to the section alias", () => {
    expect(formatWorkspaceHash({ view: "replay", replaySection: "games" })).toBe("#/games");
    expect(formatWorkspaceHash({ view: "replay", replaySection: "scout" })).toBe("#/scout");
    expect(formatWorkspaceHash({ view: "replay" })).toBe("#/games");
  });

  it("accepts a bare section view from callers that do not know the internal view", () => {
    expect(formatWorkspaceHash({ view: "games" })).toBe("#/games");
    expect(formatWorkspaceHash({ view: "scout" })).toBe("#/scout");
  });

  it("parses #/games and #/scout to replay + section", () => {
    expect(parseWorkspaceHash("#/games")).toEqual({
      view: "replay",
      replaySection: "games",
      repertoireId: null,
      ply: null,
      node: null,
    });
    expect(parseWorkspaceHash("#/scout")).toEqual({
      view: "replay",
      replaySection: "scout",
      repertoireId: null,
      ply: null,
      node: null,
    });
  });

  it("round-trips each section through serialize + parse (refresh/back-forward)", () => {
    for (const replaySection of ["games", "scout"]) {
      const loc = { view: "replay", replaySection, repertoireId: null, ply: null, node: null };
      const href = serializeWorkspaceLocation(loc, "https://x.test/app");
      expect(parseWorkspaceLocation("https://x.test" + href)).toEqual(loc);
    }
  });

  it("names the open Scout report's players and colour, and only there", () => {
    const scoutReport = { usernames: ["RookieRiver", "Thin-Player"], color: "white" };
    const hash = formatWorkspaceHash(workspaceLocationFromState({ currentView: "replay", replaySection: "scout", scoutReport }));
    expect(parseWorkspaceHash(hash).scoutReport).toEqual(scoutReport);
    expect(parseWorkspaceHash("#/scout?player=a%20b<,ok_name").scoutReport).toEqual({ usernames: ["ok_name"], color: "both" });
    expect(formatWorkspaceHash(workspaceLocationFromState({ currentView: "replay", replaySection: "games", scoutReport }))).toBe("#/games");
  });

  it("never serializes a bare #/replay hash", () => {
    expect(formatWorkspaceHash({ view: "replay", replaySection: "scout", repertoireId: "r1" }))
      .toBe("#/scout?rep=r1");
  });

  it("reads the replay section from app state only on the replay view", () => {
    expect(
      workspaceLocationFromState({ currentView: "replay", replaySection: "scout" }),
    ).toEqual({ view: "replay", replaySection: "scout", repertoireId: null, ply: null, node: null });
    expect(
      workspaceLocationFromState({ currentView: "build", replaySection: "scout" }),
    ).toEqual({ view: "build", replaySection: null, repertoireId: null, ply: null, node: null });
  });

  it.each([
    ["games", "#/games"],
    ["scout", "#/scout"],
  ])("creates one history entry when opening %s from another view", (replaySection, expectedHash) => {
    const state = { currentView: "dashboard", replaySection: "games" };
    const entries = [];
    const history = {
      pushState(location, _unused, href) {
        entries.push({ location, href });
      },
    };

    activateWorkspaceTab(
      { view: "replay", replaySection },
      {
        setReplaySection(next, { syncUrl }) {
          expect(syncUrl).toBe(false);
          state.replaySection = next;
        },
        switchView(next) {
          state.currentView = next;
          const location = workspaceLocationFromState(state);
          history.pushState(location, "", formatWorkspaceHash(location));
        },
      },
    );

    expect(entries).toEqual([
      {
        location: {
          view: "replay",
          replaySection,
          repertoireId: null,
          ply: null,
          node: null,
        },
        href: expectedHash,
      },
    ]);
  });

  it("app wires section restoration for direct open and popstate", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const { dirname, join } = await import("node:path");
    const root = dirname(fileURLToPath(import.meta.url));
    const app = appSource();
    expect(app).toContain("replayState.replaySection = loc.replaySection");
    expect(app).toContain("setReplaySection(replayState.replaySection, { syncUrl: false })");
    expect(app).toContain('button.dataset.replaySection === (replayState.replaySection || "games")');
  });
});
