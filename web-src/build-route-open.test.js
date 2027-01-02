import { describe, expect, it, vi } from "vitest";
import { appSource } from "./test-app-source.js";

// Entering Repertoire with nothing open: it opens the tree the link names (Train's
// falls into Build's link), else the one last open here, else the last edited.
// "No repertoire open" is for an account that has none.
const source = appSource();
const start = source.indexOf("async function openBuildRepertoire(");
const body = source.slice(start, source.indexOf("\n}\n", start) + 2);

let painted = [];
async function enterBuild({ href = "http://x/static/#/build", signedIn = true, shown = null, last = null,
  reps = [], deleting = [], sharedToken = null, known = false, draft = null, during = () => {} } = {}) {
  const editRepertoire = vi.fn(async () => {});
  const state = { shown };
  const buildState = { buildLoading: false, buildLoadTarget: null };
  painted = [];
  const deps = {
    appState: { signedIn, sharedToken, pendingRepDeletes: new Set(deleting) },
    shownOrLoadingRepertoireId: () => state.shown,
    parseWorkspaceLocation: (url) => ({ repertoireId: new URL(url).hash.match(/rep=([^&]+)/)?.[1] || null }),
    window: { location: { href } }, workspaceNavigationSeq: 1, api: null, currentOwnerId: () => "me",
    cachedRepertoireList: async () => { during(state); return reps && reps.map((id) => ({ id })); },
    buildState, repertoiresKnown: () => known, setBuildLoading: (on) => { buildState.buildLoading = on; painted.push(on ? "loading" : "ready"); },
    libraryEntry: { showBuildError: () => painted.push("error") },
    startDraft: () => draft, paintBuildEmpty: () => painted.push("start"), LAST_BUILD_KEY: "k", readLayoutPref: () => last, editRepertoire, syncWorkspaceUrl: vi.fn(),
  };
  await new Function(...Object.keys(deps), `return (${body});`)(...Object.values(deps))();
  return editRepertoire.mock.calls;
}

describe("entering Repertoire", () => {
  it("opens the repertoire the link names", async () => {
    expect(await enterBuild({ href: "http://x/static/#/build?rep=r1", reps: ["r2"], last: "r2" })).toEqual([["r1", null, { fromUrl: true }]]);
  });

  it("keeps the tree already shown or loading", async () => {
    expect(await enterBuild({ shown: "r1", reps: ["r2"] })).toEqual([]);
  });

  it("opens the one last open, else the last edited", async () => {
    expect((await enterBuild({ reps: ["r1", "r2"], last: "r2" }))[0][0]).toBe("r2");
    expect((await enterBuild({ reps: ["r1", "r2"], last: "gone" }))[0][0]).toBe("r1");
    expect((await enterBuild({ reps: ["r1", "r2"], last: "r1", deleting: ["r1"] }))[0][0]).toBe("r2");
  });

  it("stays on a repertoire being started", async () => {
    expect(await enterBuild({ reps: ["r1"], known: true, draft: { side: "white", sans: ["d4"] } })).toEqual([]);
    expect(painted).toEqual(["start"]);
  });

  it("opens nothing without a repertoire, signed out, or over a shared tree", async () => {
    expect(await enterBuild()).toEqual([]);
    expect(await enterBuild({ reps: null })).toEqual([]);
    expect(await enterBuild({ reps: ["r1"], signedIn: false })).toEqual([]);
    expect(await enterBuild({ reps: ["r1"], sharedToken: "t" })).toEqual([]);
  });

  it("shows the panel loading, never the first screen, until the listing says there is none", async () => {
    await enterBuild({ reps: ["r1"], during: () => expect(painted).toEqual(["loading"]) });
    expect(painted).toEqual(["loading"]);
    await enterBuild();
    expect(painted).toEqual(["loading", "ready"]);
    await enterBuild({ known: true });
    expect(painted).toEqual([]);
    await enterBuild({ reps: null });
    expect(painted).toEqual(["loading", "ready", "error"]);
  });

  it("yields to a repertoire opened while the list was loading", async () => {
    expect(await enterBuild({ reps: ["r1"], during: (state) => { state.shown = "r9"; } })).toEqual([]);
  });
});
