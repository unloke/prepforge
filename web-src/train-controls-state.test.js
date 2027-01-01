// Train's controls exist only where they work: the board bar carries Hint and
// Skip during a drill, Takeback and Resign during a game, and nothing on Home.
// Nothing is ever left on screen disabled for "wrong mode". A guest's rows say
// what unlocks them instead of going dead.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDocument, setup } from "./controllers/train-home.fixture.js";
import { createTrainHome, showTrainResult } from "./controllers/train-home.js";
import { saveRehearsal } from "./train-rehearsal.js";
import { provideApp } from "./core/app-context.js";
vi.mock("./core/api.js", async (orig) => ({ ...await orig(), api: vi.fn(), playerDayQuery: vi.fn() }));
vi.mock("./train-play.js", async (orig) => ({ ...await orig(), confirmAbandonGame: vi.fn() }));
vi.mock("./controllers/train-session.js", () => import("./controllers/train-session.fixture.js"));
vi.mock("./account-entry.js", async (orig) => ({ ...await orig(), ensureSession: vi.fn(async () => true) }));
vi.mock("./train-banner.js", () => ({ setTrainBanner: vi.fn(), updateTrainTurnBadge: vi.fn() }));

let doc;
beforeEach(() => {
  doc = fakeDocument();
  vi.stubGlobal("document", doc);
});
afterEach(() => vi.unstubAllGlobals());

const shown = (id) => !doc.getElementById(id).hidden;
const bar = () => ({
  hint: shown("train-hint"), skip: shown("train-skip"),
  takeback: shown("play-takeback"), resign: shown("play-resign"), analyze: shown("play-analyze"),
});

function screen(state) {
  const { deps } = setup({ currentView: "train", ...state });
  createTrainHome(deps).syncTrainScreen();
  return doc.getElementById("view-train").dataset.trainScreen;
}

describe("the board bar's action slot", () => {
  it("is empty on Home", () => {
    expect(screen({ trainMode: "smart" })).toBe("home");
    expect(bar()).toEqual({ hint: false, skip: false, takeback: false, resign: false, analyze: false });
  });

  it("holds Hint and Skip during a drill", () => {
    expect(screen({ trainMode: "smart", smart: { prompt: {} } })).toBe("session");
    expect(bar()).toEqual({ hint: true, skip: true, takeback: false, resign: false, analyze: false });
    expect(screen({ trainMode: "all_lines", smart: { prompt: {}, rehearse: true } })).toBe("session");
    expect(bar()).toEqual({ hint: true, skip: true, takeback: false, resign: false, analyze: false });
  });

  it("holds Takeback and Resign during a game", () => {
    expect(screen({ trainMode: "play", play: { active: true, history: [] } })).toBe("session");
    expect(bar()).toEqual({ hint: false, skip: false, takeback: true, resign: true, analyze: false });
  });

  it("offers Analyze game only on a finished game that has moves", () => {
    expect(screen({ trainMode: "play", play: { active: false, history: [{ uci: "e2e4" }] } })).toBe("result");
    expect(bar().analyze).toBe(true);
    screen({ trainMode: "play", play: { active: false, history: [] } });
    expect(bar().analyze).toBe(false);
    screen({ trainMode: "smart", trainResult: { mode: "smart" } });
    expect(bar().analyze).toBe(false);
  });

  it("shows exactly one of Home, the session card and the result card", () => {
    for (const [state, visible] of [
      [{ trainMode: "smart" }, "train-home"],
      [{ trainMode: "smart", trainStarting: true }, "train-progress-panel"],
      [{ trainMode: "smart", trainResult: { mode: "smart" } }, "train-summary"],
    ]) {
      screen(state);
      expect(["train-home", "train-progress-panel", "train-summary"].filter(shown)).toEqual([visible]);
    }
  });
});

describe("Home rows", () => {
  it("labels an unfinished rehearsal Resume and offers a fresh Start over", async () => {
    const data = new Map();
    vi.stubGlobal("localStorage", { getItem: k => data.get(k), setItem: (k, v) => data.set(k, v) });
    const { deps } = setup({ currentView: "train", sharedRepertoireList: [] });
    saveRehearsal("u1", "r1", 1, 2);
    await createTrainHome(deps).paintTrainHome();
    expect(doc.getElementById("start-rehearse").textContent).toBe("Resume rehearsal 2 / 2");
    expect(doc.getElementById("restart-rehearse").hidden).toBe(false);
    await doc.getElementById("restart-rehearse").click();
    expect(deps.startTraining).toHaveBeenCalledWith("all_lines", expect.objectContaining({ repertoireId: "r1", fresh: true }));
  });

  it("with several repertoires and none in scope, Rehearse asks which, unless one was left unfinished", async () => {
    const data = new Map();
    vi.stubGlobal("localStorage", { getItem: k => data.get(k), setItem: (k, v) => data.set(k, v) });
    const { deps } = setup({ currentView: "train" });
    await createTrainHome(deps).paintTrainHome();
    expect(doc.getElementById("start-rehearse").textContent).toBe("Rehearse");
    saveRehearsal("u1", "s1", 3, 9);
    await createTrainHome(deps).paintTrainHome();
    expect(doc.getElementById("start-rehearse").textContent).toBe("Resume Coach QGD · 4 / 9");
  });

  it("flushes the paused Due cursor before discarding it or requesting Home's preview", async () => {
    const { appState, deps } = setup({ currentView: "train", trainMode: "smart", smart: { cardIndex: 2, queue: [1, 2, 3, 4, 5] } });
    let release;
    const flush = vi.fn(() => new Promise(resolve => { release = resolve; }));
    provideApp({ shell: { syncWorkspaceUrl: vi.fn() }, persistence: { flushTrainSync: flush } });
    const home = createTrainHome(deps);
    const leaving = home.leaveToHome();
    await vi.waitFor(() => expect(flush).toHaveBeenCalledOnce());
    expect(appState.smart.cardIndex).toBe(2);
    expect(deps.api).not.toHaveBeenCalled();
    deps.api.mockResolvedValue({ next_session: { cards: 3, targets: 3, resumed: true, upcoming: [{ kind: "due", repertoire_id: "r1", repertoire_name: "Remaining" }] } });
    release(true);
    await leaving;
    await vi.waitFor(() => expect(doc.getElementById("train-due-meta").textContent).toBe("3 moves left"));
    expect(doc.getElementById("train-due-next").innerHTML).toContain("Remaining");
  });
  it("a visitor lands on Practice; Drill leads to an opening", async () => {
    const { deps } = setup({ signedIn: false, repertoireList: [], sharedRepertoireList: [] });
    await createTrainHome(deps).paintTrainHome();
    expect(doc.getElementById("start-train").textContent).toBe("Choose an opening");
    expect(doc.getElementById("start-train").dataset.action).toBe("library");
    expect(doc.getElementById("start-train").disabled).toBe(false);
    expect(doc.getElementById("view-train").getAttribute("data-bare")).toBe("");
    expect(doc.getElementById("view-train").dataset.trainPane).toBe("play");
    expect(doc.getElementById("start-play").disabled).toBe(false);
  });

  it("an account with no repertoire is sent to Library rather than shown a dead Start", async () => {
    const { deps } = setup({ repertoireList: [], sharedRepertoireList: [] });
    await createTrainHome(deps).paintTrainHome();
    expect(doc.getElementById("start-train").dataset.action).toBe("library");
    expect(doc.getElementById("view-train").getAttribute("data-bare")).toBe("");
  });

  it("the Due row reads the preview for its own scope and paints Resume from it", async () => {
    const { deps } = setup({ trainScope: { repertoireId: "r1", label: "Italian" } });
    deps.api.mockResolvedValue({ next_session: { cards: 4, resumed: true, targets: 2, due: 2 }, outlook: { now: 2, today: 2, week: 3 } });
    await createTrainHome(deps).paintTrainHome();
    expect(deps.api).toHaveBeenCalledWith(expect.stringContaining("summary?repertoire_id=r1&preview=true"));
    expect(doc.getElementById("start-train").textContent).toBe("Resume");
    expect(doc.getElementById("train-due-meta").textContent).toBe("2 moves left");
  });

  it("the Due row previews upcoming moves without changing scope", async () => {
    const { deps } = setup({ signedIn: true });
    deps.api.mockResolvedValue({
      next_session: {
        cards: 2, resumed: 0, targets: 2, due: 1,
        upcoming: [{ kind: "due", repertoire_id: "r1", repertoire_name: "Italian", color: "white", line: "1.e4 e5 2.Nf3" }],
      },
      outlook: { now: 1, today: 1, week: 2 },
    });
    await createTrainHome(deps).paintTrainHome();
    const list = doc.getElementById("train-due-next");
    expect(list.hidden).toBe(false);
    expect(String(list.innerHTML)).toContain("Italian");
    expect(String(list.innerHTML)).not.toContain("<button");
    expect(String(list.innerHTML)).toContain("1...e5 2.Nf3");
  });

  it("hides the Recent section on Home when there are no finished runs", async () => {
    const { deps } = setup({ signedIn: true });
    await createTrainHome(deps).paintTrainHome();
    expect(doc.getElementById("train-recent-home").hidden).toBe(true);
    expect(String(doc.getElementById("train-recent-home").innerHTML)).toBe("");
  });

  it("a repertoire opponent with nothing picked cannot start a game", async () => {
    const { deps } = setup({ playBook: "repertoire", playRepertoireIds: [] });
    await createTrainHome(deps).paintTrainHome();
    expect(doc.getElementById("start-play").disabled).toBe(true);
    expect(doc.getElementById("train-play-reps").hidden).toBe(false);
  });
});

describe("the Result", () => {
  it("offers more moves after a clean run of one own repertoire only", () => {
    const { appState } = setup({ currentView: "train", trainMode: "smart", trainScope: { repertoireId: "r1" }, repertoireList: [{ id: "r1", name: "Italian" }] });
    const extend = doc.getElementById("train-summary-extend");
    showTrainResult({ mode: "smart", title: "Round done", cells: [] });
    expect(extend.hidden).toBe(false);
    showTrainResult({ mode: "smart", title: "Round done", cells: [], next: { action: "missed", label: "Drill missed (1)", targets: ["n1"] } });
    expect(extend.hidden).toBe(true);
    appState.trainScope = null;
    showTrainResult({ mode: "smart", title: "Round done", cells: [] });
    expect(extend.hidden).toBe(true);
  });
});
