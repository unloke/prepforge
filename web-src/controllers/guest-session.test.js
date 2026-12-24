import { beforeEach, expect, it, vi } from "vitest";
import { createGuestSession } from "./guest-session.js";

let appState, deps, ensureSession;
beforeEach(() => {
  vi.stubGlobal("localStorage", { setItem: vi.fn(), removeItem: vi.fn() });
  appState = { signedIn: false };
  deps = {
    appState, postJson: vi.fn(async () => ({ id: "g1", email: null })), setStatus: vi.fn(),
    applySession: (me) => Object.assign(appState, { signedIn: true, guest: !me.email }),
    renderAccountChip: vi.fn(), onExpired: vi.fn(), onGuestStarted: vi.fn(async () => {}), saveDeviceStrength: vi.fn(async () => {}),
  };
  ensureSession = createGuestSession(deps);
});

it("turns a visitor into a guest once, around what they are doing", async () => {
  expect(await Promise.all([ensureSession(), ensureSession()])).toEqual([true, true]);
  expect(await ensureSession()).toBe(true);
  expect(deps.postJson).toHaveBeenCalledTimes(1);
  expect(deps.saveDeviceStrength).toHaveBeenCalledTimes(1);
  expect(deps.onGuestStarted).toHaveBeenCalledTimes(1);
  expect(appState).toMatchObject({ signedIn: true, guest: true });
});

it("says why when it cannot start, and tries again next time", async () => {
  deps.postJson.mockRejectedValueOnce(new Error("offline"));
  expect(await ensureSession()).toBe(false);
  expect(deps.setStatus).toHaveBeenCalledWith("offline", { severity: "error" });
  expect(await ensureSession()).toBe(true);
});

it("leaves an ended account session to the sign-in form", async () => {
  Object.assign(appState, { signedIn: true, sessionExpired: true });
  expect(await ensureSession()).toBe(false);
  expect(deps.onExpired).toHaveBeenCalled();
  expect(deps.postJson).not.toHaveBeenCalled();
});
