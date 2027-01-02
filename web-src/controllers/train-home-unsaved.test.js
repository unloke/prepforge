// ‹ Train never waits for the connection: the answers are kept on this device
// and sent when it comes back.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDocument, setup } from "./train-home.fixture.js";
import { createTrainHome } from "./train-home.js";
import { provideApp } from "../core/app-context.js";
vi.mock("../core/api.js", async (orig) => ({ ...await orig(), api: vi.fn(), playerDayQuery: vi.fn() }));
vi.mock("../train-play.js", async (orig) => ({ ...await orig(), confirmAbandonGame: vi.fn() }));
vi.mock("./train-session.js", () => import("./train-session.fixture.js"));
vi.mock("../account-entry.js", async (orig) => ({ ...await orig(), ensureSession: vi.fn(async () => true) }));
vi.mock("../train-banner.js", () => ({ setTrainBanner: vi.fn(), updateTrainTurnBadge: vi.fn() }));

beforeEach(() => vi.stubGlobal("document", fakeDocument()));
afterEach(() => vi.unstubAllGlobals());

describe("‹ Train with unsaved progress", () => {
  it.each([["refused", async () => false], ["failing", async () => { throw new Error("offline"); }], ["hanging", () => new Promise(() => {})]])("leaves with a %s save", async (_kind, save) => {
    const { appState, deps } = setup({ currentView: "train", trainMode: "smart", smart: { prompt: {} }, trainEntryVersion: 4 });
    provideApp({ shell: { syncWorkspaceUrl: vi.fn() }, persistence: { flushTrainSync: vi.fn(save) } });
    await createTrainHome(deps).leaveToHome();
    expect(appState.smart).toBeNull();
    expect(appState.trainEntryVersion).toBe(5);
    expect(deps.resetTrainBoardIdle).toHaveBeenCalled();
  });
});
