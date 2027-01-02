// Result -> the next step keeps the run's scope: a round of one repertoire leads to
// the next round of it, an all-repertoires one stays mixed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeDocument, setup } from "./controllers/train-home.fixture.js";
vi.mock("./core/api.js", async (orig) => ({ ...await orig(), api: vi.fn(), playerDayQuery: vi.fn() }));
vi.mock("./train-play.js", async (orig) => ({ ...await orig(), confirmAbandonGame: vi.fn() }));
vi.mock("./controllers/train-session.js", () => import("./controllers/train-session.fixture.js"));
vi.mock("./account-entry.js", async (orig) => ({ ...await orig(), ensureSession: vi.fn(async () => true) }));
vi.mock("./train-banner.js", () => ({ setTrainBanner: vi.fn(), updateTrainTurnBadge: vi.fn() }));


const REP = "rep-1";


describe("the next step keeps the finished run's scope", () => {
  let doc;
  beforeEach(() => { doc = fakeDocument(); vi.stubGlobal("document", doc); });
  afterEach(() => vi.unstubAllGlobals());

  it("goes on with the next round of that repertoire", async () => {
    const { deps } = setup({ currentView: "train", trainMode: "smart", trainScope: { repertoireId: REP, label: "Caro-Kann" }, trainResult: { mode: "smart", next: [{ action: "round", repertoireId: REP }] } });
    await doc.getElementById("train-summary-next").click();
    await vi.waitFor(() => expect(deps.startTraining).toHaveBeenCalledWith("smart", expect.objectContaining({ fresh: false, repertoireId: REP, targetNodeIds: [] })));
  });

  it("goes on with the next round of all of them", async () => {
    const { deps } = setup({ currentView: "train", trainMode: "smart", trainScope: { repertoireId: null, label: "All repertoires" }, trainResult: { mode: "smart", next: [{ action: "round", repertoireId: null }] } });
    await doc.getElementById("train-summary-next").click();
    await vi.waitFor(() => expect(deps.startTraining).toHaveBeenCalledWith("smart", expect.objectContaining({ fresh: false, repertoireId: null, targetNodeIds: [] })));
  });

  it("drills only what the run missed", async () => {
    const { deps } = setup({ currentView: "train", trainMode: "smart", trainResult: { mode: "smart", next: [{ action: "missed", repertoireId: REP, targets: ["n1"] }] } });
    await doc.getElementById("train-summary-next").click();
    await vi.waitFor(() => expect(deps.startTraining).toHaveBeenCalledWith("smart", expect.objectContaining({ fresh: true, repertoireId: REP, targetNodeIds: ["n1"], onlyTargetNodes: true })));
  });

  it("rehearses the same repertoire again", async () => {
    const { deps } = setup({ currentView: "train", trainMode: "all_lines", trainingRepertoireId: "rep-2", trainResult: { mode: "all_lines" } });
    await doc.getElementById("train-summary-again").click();
    await vi.waitFor(() => expect(deps.startTraining).toHaveBeenCalledWith("all_lines", expect.objectContaining({ repertoireId: "rep-2" })));
  });

  it("finds another random position after a Random game", async () => {
    const { deps } = setup({ currentView: "train", trainMode: "play", play: { active: false, luckyReason: "titled-game" }, trainResult: { mode: "play" } });
    await doc.getElementById("train-summary-again").click();
    await vi.waitFor(() => expect(deps.onFeelingLucky).toHaveBeenCalledOnce());
    expect(deps.startPlaySessionTracked).not.toHaveBeenCalled();
  });
});
