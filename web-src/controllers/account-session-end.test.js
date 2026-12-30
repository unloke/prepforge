// Session expiry: a signed-in user whose session ended sees the sign-in
// dialog. Closing it used to leave the account menu and the account's Library
// on screen. Now the server is asked, the pending work goes to the durable
// outbox, and the page reloads into the signed-out shell. A guest closing the
// same dialog, a session the server still knows, and an outbox write that
// failed all leave the page alone.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAccountController } from "./account.js";

function makeController({ api = vi.fn(), postJson = vi.fn(), onReload = vi.fn(), beforeSessionEnd = null, onOwnerChanged = vi.fn() } = {}) {
  const appState = { signedIn: false, accountUsername: null, accountUserId: null, authProviders: null, lichessUsername: null };
  const setStatus = vi.fn();
  const controller = createAccountController({
    appState, api, postJson, setStatus, showConfirmModal: vi.fn(), refreshAutoMaiaRating: vi.fn(),
    onReload, beforeSessionEnd, onOwnerChanged,
  });
  return { appState, controller, setStatus, onReload, onOwnerChanged };
}

describe("session ended", () => {
  let overlays;
  beforeEach(() => {
    overlays = [];
    globalThis.sessionStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    globalThis.window = { location: { hash: "#/dashboard", href: "https://x.test/#/dashboard" } };
    globalThis.document = {
      getElementById: () => null,
      querySelector: (sel) => (sel === "dialog.auth-modal" ? overlays.find((o) => !o.removed) || null : null),
      createElement: () => {
        const overlay = {
          className: "", dataset: {}, removed: false, listeners: {},
          get innerHTML() { return this._html ?? ""; }, set innerHTML(value) { this._html = String(value); },
          addEventListener(name, fn) { this.listeners[name] = fn; },
          setAttribute() {},
          showPopover() {},
          hidePopover() {},
          contains: () => false,
          querySelector: () => null,
          remove() { this.removed = true; },
        };
        overlays.push(overlay);
        return overlay;
      },
      body: { appendChild: () => {} },
      addEventListener: () => {},
      removeEventListener: () => {},
    };
  });
  afterEach(() => {
    delete globalThis.sessionStorage;
    delete globalThis.window;
    delete globalThis.document;
  });

  const unauthorized = () => Object.assign(new Error("Sign in"), { status: 401 });

  it("dismissing the session-ended sign-in keeps the outbox, then reloads signed out", async () => {
    const order = [];
    const api = vi.fn().mockImplementation(async () => { order.push("me"); throw unauthorized(); });
    const beforeSessionEnd = vi.fn().mockImplementation(async () => { order.push("outbox"); return true; });
    const onReload = vi.fn(() => order.push("reload"));
    const { appState, controller, onOwnerChanged } = makeController({ api, beforeSessionEnd, onReload });
    Object.assign(appState, { signedIn: true, accountUserId: "u1", ownerGeneration: 3 });
    controller.handleAuthRequired();
    expect(String(overlays[0].innerHTML)).toContain("Session ended");
    overlays[0].listeners.click({ target: { dataset: { action: "close" } } });
    await vi.waitFor(() => expect(onReload).toHaveBeenCalledTimes(1));
    expect(api).toHaveBeenCalledWith("/api/auth/me");
    expect(order).toEqual(["me", "outbox", "reload"]);
    expect(appState).toMatchObject({ signedIn: false, accountUserId: null, ownerGeneration: 4 });
    expect(onOwnerChanged).toHaveBeenCalledTimes(1);
  });

  it("stays signed in when the server still knows the session", async () => {
    const api = vi.fn().mockResolvedValue({ id: "u1" });
    const beforeSessionEnd = vi.fn();
    const { appState, controller, onReload } = makeController({ api, beforeSessionEnd });
    appState.signedIn = true;
    controller.handleAuthRequired();
    overlays[0].listeners.click({ target: { dataset: { action: "close" } } });
    await vi.waitFor(() => expect(api).toHaveBeenCalledWith("/api/auth/me"));
    await Promise.resolve();
    expect(beforeSessionEnd).not.toHaveBeenCalled();
    expect(onReload).not.toHaveBeenCalled();
    expect(appState.signedIn).toBe(true);
  });

  it("does not reload away work the outbox could not keep", async () => {
    const api = vi.fn().mockRejectedValue(unauthorized());
    const beforeSessionEnd = vi.fn().mockResolvedValue(false);
    const { appState, controller, onReload, setStatus } = makeController({ api, beforeSessionEnd });
    appState.signedIn = true;
    controller.handleAuthRequired();
    overlays[0].listeners.click({ target: { dataset: { action: "close" } } });
    await vi.waitFor(() => expect(setStatus).toHaveBeenCalledWith(expect.stringContaining("Sign in to save"), { severity: "error" }));
    expect(onReload).not.toHaveBeenCalled();
    expect(appState.signedIn).toBe(true);
  });

  it("a guest whose session is gone starts over without being asked to sign in", async () => {
    const api = vi.fn().mockRejectedValue(Object.assign(new Error("gone"), { status: 401 }));
    const { appState, controller, onReload } = makeController({ api });
    Object.assign(appState, { signedIn: true, guest: true });
    controller.handleAuthRequired();
    await vi.waitFor(() => expect(onReload).toHaveBeenCalledTimes(1));
    expect(overlays).toHaveLength(0);
    expect(appState.signedIn).toBe(false);
  });

  it("says a reset link has expired before a new password is typed", async () => {
    const expired = Object.assign(new Error("this reset link is invalid or has expired"), { status: 400 });
    const postJson = vi.fn().mockRejectedValue(expired);
    globalThis.window.location.href = "https://x.test/?reset_password=old-token";
    globalThis.window.history = { state: null, replaceState: vi.fn() };
    const { controller } = makeController({ postJson });
    controller.openResetFromUrl();
    expect(overlays[0].dataset.mode).toBe("reset");
    await vi.waitFor(() => expect(overlays[0].dataset.mode).toBe("forgot"));
    expect(postJson).toHaveBeenCalledWith("/api/auth/password/reset/check", { token: "old-token" });
    expect(String(overlays[0].innerHTML)).toContain("That link has expired");
    expect(window.history.replaceState).toHaveBeenCalledWith(null, "", "/");
  });

  it("keeps the reset form up when the check itself fails", async () => {
    const postJson = vi.fn().mockRejectedValue(new Error("offline"));
    globalThis.window.location.href = "https://x.test/?reset_password=token";
    const { controller } = makeController({ postJson });
    controller.openResetFromUrl();
    await Promise.resolve();
    await Promise.resolve();
    expect(overlays[0].dataset.mode).toBe("reset");
  });

  it("offers a password reset only where a link can be mailed", () => {
    const { appState, controller } = makeController();
    for (const [password_reset, offered] of [[true, true], [undefined, true], [false, false]]) {
      appState.authProviders = { google: false, password: true, password_reset };
      controller.openAuthModal("login");
      expect(String(overlays.at(-1).innerHTML).includes("Forgot password?")).toBe(offered);
      overlays.at(-1).removed = true;
    }
  });

  it("shows what was typed on request, and says at sign-up when nothing can reset it", () => {
    const { appState, controller } = makeController();
    for (const [password_reset, warned] of [[true, false], [false, true]]) {
      appState.authProviders = { google: false, password: true, password_reset };
      controller.openAuthModal("register");
      expect(String(overlays.at(-1).innerHTML).includes("can't be reset by email")).toBe(warned);
      overlays.at(-1).removed = true;
    }
    const overlay = overlays.at(-1), input = { type: "password" }, attrs = { "aria-pressed": "false" };
    overlay.querySelectorAll = () => [input];
    const button = { dataset: { action: "reveal" }, getAttribute: (name) => attrs[name], setAttribute: (name, v) => { attrs[name] = v; } };
    overlay.listeners.click({ target: button });
    expect([input.type, attrs["aria-pressed"], button.textContent]).toEqual(["text", "true", "Hide password"]);
    overlay.listeners.click({ target: button });
    expect(input.type).toBe("password");
  });

  it("ignores straggling 401s after sign-in succeeds so the modal stays closed", async () => {
    const postJson = vi.fn().mockResolvedValue({ id: "u1", email: "alice@example.com", display_name: "Alice" });
    const onReload = vi.fn();
    const appState = { signedIn: false, accountUsername: null, accountUserId: null };
    const controller = createAccountController({
      appState, api: vi.fn(), postJson, setStatus: vi.fn(), showConfirmModal: vi.fn(),
      refreshAutoMaiaRating: vi.fn(), onReload,
    });
    controller.openAuthModal("login");
    expect(overlays).toHaveLength(1);
    const fields = {
      email: { value: "alice@example.com", setAttribute() {}, removeAttribute() {} },
      password: { value: "longenough", setAttribute() {}, removeAttribute() {} },
      error: { textContent: "" },
    };
    const submit = { disabled: false, textContent: "Sign in" };
    overlays[0].querySelector = (sel) =>
      sel === '[data-action="submit"]' ? submit : fields[sel.match(/data-auth="([^"]+)"/)?.[1]] || null;
    overlays[0].listeners.click({ target: { dataset: { action: "submit" } } });
    await vi.waitFor(() => expect(onReload).toHaveBeenCalledTimes(1));
    expect(overlays[0].removed).toBe(true);
    controller.handleAuthRequired();
    expect(overlays).toHaveLength(1);
  });
});
