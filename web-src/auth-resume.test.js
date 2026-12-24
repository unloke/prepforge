import { describe, expect, it, vi } from "vitest";
import { savePendingAction, takePendingAction, isPendingActionId } from "./auth-gate.js";
import { appSource } from "./test-app-source.js";

const source = appSource();
function harness() {
  const deps = {
    switchView: vi.fn(), setStatusError: vi.fn(), createTeam: vi.fn(async () => {}),
    appState: { signedIn: true }, isPendingActionId,
  };
  const start = source.indexOf("const PENDING_ACTION_HANDLERS = {");
  const end = source.indexOf("\n};", start) + 3;
  const resumeStart = source.indexOf("async function resumeAfterSignIn(");
  const resumeEnd = source.indexOf("\n}\n", resumeStart) + 2;
  const resume = new Function(...Object.keys(deps),
    `${source.slice(start, end)}\n${source.slice(resumeStart, resumeEnd)}; return resumeAfterSignIn;`)(...Object.values(deps));
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  return { resume, storage, deps };
}

describe("the pending action", () => {
  it("reopens New team once after signing up", async () => {
    const h = harness();
    savePendingAction("new-team", { storage: h.storage, route: "#/teams" });
    await h.resume({ pending: takePendingAction({ storage: h.storage }) });
    await h.resume({ pending: takePendingAction({ storage: h.storage }) });
    expect(h.deps.createTeam).toHaveBeenCalledTimes(1);
    expect(h.deps.switchView).toHaveBeenCalledWith("teams");
  });
  it("does nothing without one or while signed out", async () => {
    const h = harness();
    await h.resume();
    h.deps.appState.signedIn = false;
    await h.resume({ pending: { id: "new-team" } });
    expect(h.deps.createTeam).not.toHaveBeenCalled();
  });
  it("reports a failed dialog through the existing error path", async () => {
    const h = harness();
    h.deps.createTeam.mockRejectedValueOnce(new Error("Unavailable"));
    await h.resume({ pending: { id: "new-team" } });
    expect(h.deps.setStatusError).toHaveBeenCalledWith("Unavailable");
  });
});
