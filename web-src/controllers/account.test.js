import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAccountController } from "./account.js";
import { ensureExplorerClient } from "../explorer-client.js";

function makeController({ api = vi.fn(), postJson = vi.fn(), onOpenSettings = vi.fn(), onReload = vi.fn() } = {}) {
  const appState = {
    signedIn: false,
    accountUsername: null,
    accountUserId: null,
    authProviders: null,
    lichessUsername: null,
  };
  const setStatus = vi.fn();
  const controller = createAccountController({
    appState,
    api,
    postJson,
    setStatus,
    showConfirmModal: vi.fn(),
    refreshAutoMaiaRating: vi.fn(),
    onOpenSettings, onReload,
  });
  return { appState, controller, setStatus, onOpenSettings, onReload };
}

describe("account controller", () => {
  it("keeps the owner on transient auth refresh failures; only 401 ends the session", async () => {
    const api = vi.fn().mockResolvedValue({ id: "owner", email: "owner@example.com" });
    const { appState, controller } = makeController({ api });
    await controller.refreshAuthStatus();
    for (const error of [new Error("offline"), Object.assign(new Error("down"), { status: 503 })]) {
      api.mockRejectedValueOnce(error);
      await controller.refreshAuthStatus();
      expect(appState.accountUserId).toBe("owner");
      expect(appState.signedIn).toBe(true);
    }
    api.mockRejectedValueOnce(Object.assign(new Error("expired"), { status: 401 }));
    await controller.refreshAuthStatus();
    expect(appState.accountUserId).toBeNull();
  });
  beforeEach(() => {
    globalThis.document = { getElementById: () => null };
    globalThis.localStorage = {
      values: new Map(),
      getItem(key) {
        return this.values.get(key) ?? null;
      },
      setItem(key, value) {
        this.values.set(key, String(value));
      },
      removeItem(key) {
        this.values.delete(key);
      },
    };
  });

  it("falls back to password auth when provider discovery fails", async () => {
    const api = vi.fn().mockRejectedValue(new Error("offline"));
    const { appState, controller } = makeController({ api });

    await controller.refreshAuthProviders();

    expect(appState.authProviders).toEqual({ google: false, password: true });
    expect(api).toHaveBeenCalledWith("/api/auth/providers");
  });

  it("maps server auth status into the shared app session state", async () => {
    const api = vi.fn().mockResolvedValue({
      id: "user-1",
      display_name: "alice",
    });
    const { appState, controller } = makeController({ api });

    await controller.refreshAuthStatus();

    expect(appState).toMatchObject({
      signedIn: true,
      accountUsername: "alice",
      accountUserId: "user-1",
    });
  });

  it("persists and clears the linked Lichess username", () => {
    const { appState, controller } = makeController();

    controller.setLichessUsername("  Player  ");
    expect(appState.lichessUsername).toBe("Player");
    expect(controller.getStoredLichessUsername()).toBe("Player");

    controller.setLichessUsername("");
    expect(appState.lichessUsername).toBeNull();
    expect(controller.getStoredLichessUsername()).toBeNull();
  });

  it("refreshes linked accounts without opening Settings or reusing an unlinked token", async () => {
    const api = vi.fn().mockResolvedValueOnce({ id: "user-1", display_name: "alice" })
      .mockResolvedValueOnce({ linked: true, accounts: [{ id: "a", username: "alice", is_primary: true }] })
      .mockResolvedValueOnce({ linked: false, accounts: [] });
    const { appState, controller, onOpenSettings } = makeController({ api });
    await controller.refreshAuthStatus();
    await controller.refreshLichessStatus();
    expect(appState.lichessUsername).toBe("alice");
    const reset = vi.spyOn(await ensureExplorerClient(), "resetAccount");
    try {
      await controller.refreshLichessStatus();
      expect(reset).toHaveBeenCalledOnce();
      expect(appState.lichessUsername).toBeNull();
      expect(appState.signedIn).toBe(true);
      expect(onOpenSettings).not.toHaveBeenCalled();
    } finally {
      reset.mockRestore();
    }
  });
});

// Unified sign-in gate: the reason shows inside the modal, the interrupted
// action is remembered (allowlisted), and closing the modal forgets it.
describe("sign-in gate", () => {
  let overlays;
  let docListeners;
  let session;
  beforeEach(() => {
    overlays = [];
    docListeners = {};
    session = new Map();
    globalThis.sessionStorage = {
      getItem: (k) => (session.has(k) ? session.get(k) : null),
      setItem: (k, v) => session.set(k, String(v)),
      removeItem: (k) => session.delete(k),
    };
    globalThis.window = {
      location: { hash: "#/dashboard", href: "https://x.test/#/dashboard", assign: vi.fn() },
      open: vi.fn(),
    };
    globalThis.document = {
      getElementById: () => null,
      querySelector: (sel) => (sel === "dialog.auth-modal" ? overlays.find((o) => !o.removed) || null : null),
      createElement: () => {
        const listeners = {};
        const overlay = {
          className: "",
          dataset: {},
          get innerHTML() { return this._html ?? ""; }, set innerHTML(value) { this._html = String(value); },
          removed: false,
          listeners,
          attrs: {},
          setAttribute(name, value) { this.attrs[name] = value; },
          showPopover() { this.open = true; },
          hidePopover() { this.open = false; },
          contains: () => false,
          addEventListener: (name, fn) => {
            listeners[name] = fn;
          },
          querySelector: () => null,
          remove() {
            this.removed = true;
          },
        };
        overlays.push(overlay);
        return overlay;
      },
      body: { appendChild: () => {} },
      addEventListener: (name, fn) => {
        docListeners[name] = fn;
      },
      removeEventListener: (name) => {
        delete docListeners[name];
      },
    };
  });
  afterEach(() => {
    delete globalThis.sessionStorage;
    delete globalThis.window;
  });

  it("returns true without a modal when signed in", () => {
    const { appState, controller } = makeController();
    appState.signedIn = true;
    expect(controller.requireAccount("Sign in to create a team")).toBe(true);
    expect(overlays).toHaveLength(0);
  });

  function fillForm(overlay) {
    const input = (value) => ({ value, setAttribute() {}, removeAttribute() {} });
    const fields = {
      email: input("alice@example.com"),
      password: input("longenough"),
      confirm: input("longenough"),
      error: { textContent: "" },
    };
    const submit = { disabled: false };
    overlay.querySelector = (selector) => selector === '[data-action="submit"]'
      ? submit : fields[selector.match(/data-auth="([^"]+)"/)?.[1]] || null;
    return fields;
  }

  it("serializes Enter submissions even while the button is disabled", async () => {
    let resolve;
    const postJson = vi.fn(() => new Promise((yes) => { resolve = yes; }));
    const { controller } = makeController({ postJson });
    controller.openAuthModal("login");
    fillForm(overlays[0]);
    docListeners.keydown({ key: "Enter", preventDefault() {} });
    docListeners.keydown({ key: "Enter", preventDefault() {} });
    expect(postJson).toHaveBeenCalledTimes(1);
    resolve({});
    await Promise.resolve();
  });

  it("lets Enter activate an auth button instead of submitting the form", () => {
    const postJson = vi.fn();
    const { controller } = makeController({ postJson });
    controller.openAuthModal("login");
    fillForm(overlays[0]);
    const button = { dataset: { action: "toggle" }, closest: () => button };
    const preventDefault = vi.fn();
    docListeners.keydown({ key: "Enter", target: button, preventDefault });
    if (!preventDefault.mock.calls.length) overlays[0].listeners.click({ target: button });
    expect(overlays[0].dataset.mode).toBe("register");
    expect(postJson).not.toHaveBeenCalled();
  });

  it("ignores a recovery response after the user changes auth mode", async () => {
    let resolve;
    const postJson = vi.fn(() => new Promise((yes) => { resolve = yes; }));
    const { controller } = makeController({ postJson });
    controller.openAuthModal("forgot");
    fillForm(overlays[0]);
    overlays[0].listeners.click({ target: { dataset: { action: "submit" } } });
    overlays[0].listeners.click({ target: { dataset: { action: "toggle" } } });
    expect(overlays[0].dataset.mode).toBe("login");
    expect(postJson.mock.calls[0][2]?.signal?.aborted).toBe(true);
    resolve({ dev_reset_token: "old-token" });
    await Promise.resolve();
    expect(overlays[0].dataset.mode).toBe("login");
    expect(String(overlays[0].innerHTML)).not.toContain("old-token");
  });

  it("does not reload or change a replacement modal when old sign-in completes", async () => {
    let resolve;
    const postJson = vi.fn(() => new Promise((yes) => { resolve = yes; }));
    const { controller, onReload } = makeController({ postJson });
    controller.openAuthModal("login");
    fillForm(overlays[0]);
    overlays[0].listeners.click({ target: { dataset: { action: "submit" } } });
    controller.openAuthModal("register", { pendingAction: "new-team" });
    expect(postJson.mock.calls[0][2]?.signal?.aborted).toBe(true);
    resolve({});
    await Promise.resolve();
    expect(onReload).not.toHaveBeenCalled();
    expect(overlays[1].removed).toBe(false);
    expect(JSON.parse(session.get("prepforge.pending_action")).id).toBe("new-team");
    expect(docListeners.keydown).toBeTypeOf("function");
  });

  it("opens the modal with the reason, a close button and labelled inputs", () => {
    const { controller, setStatus } = makeController();
    expect(controller.requireAccount("Sign in to create a team", "new-team")).toBe(false);
    const html = overlays[0].innerHTML;
    expect(String(html)).toContain("Create an account to create a team");
    expect(String(html)).toContain('data-action="close"');
    expect(String(html)).toContain('for="auth-email"');
    expect(String(html)).toContain('id="auth-email"');
    expect(String(html)).toContain('for="auth-password"');
    expect(String(html)).toContain("auth-switch");
    expect(setStatus).not.toHaveBeenCalled();
    expect(JSON.parse(session.get("prepforge.pending_action"))).toMatchObject({
      id: "new-team",
      route: "#/dashboard",
    });
  });

  it("forgets the pending action when the user closes the modal", () => {
    const { controller } = makeController();
    controller.requireAccount("Sign in to create a team", "new-team");
    overlays[0].listeners.click({ target: { dataset: { action: "close" } } });
    expect(overlays[0].removed).toBe(true);
    expect(session.has("prepforge.pending_action")).toBe(false);
    expect(docListeners.keydown).toBeUndefined();
  });

  it("hands focus back to the control that opened it on dismiss", () => {
    const { controller } = makeController();
    const opener = { isConnected: true, getClientRects: () => [{}], focus: vi.fn() };
    document.activeElement = opener;
    controller.requireAccount("Sign in to create", "new-team");
    overlays[0].listeners.click({ target: { dataset: { action: "close" } } });
    expect(opener.focus).toHaveBeenCalled();
  });

  it("passes the team name through the gate and Google redirect", () => {
    const { controller } = makeController();
    const data = { name: "Knight Club" };
    controller.requireAccount("Sign in to create", "new-team", data);
    overlays[0].listeners.click({ target: { dataset: { action: "google" } } });
    expect(window.location.assign).toHaveBeenCalledWith("/api/auth/google/login");
    expect(session.has("prepforge.auth_return")).toBe(true);
    expect(JSON.parse(session.get("prepforge.pending_action")).data).toEqual(data);
    overlays[0].listeners.click({ target: { dataset: { action: "close" } } });
    expect(session.has("prepforge.pending_action")).toBe(false);
  });

  it("asks a guest for an account where one is needed", () => {
    const { appState, controller } = makeController();
    Object.assign(appState, { signedIn: true, guest: true });
    expect(controller.requireAccount("Sign in to create a team", "new-team")).toBe(false);
    expect(overlays[0].dataset.mode).toBe("register");
  });

  it("opens Lichess on the click and sends it on once a visitor has a session", async () => {
    const postJson = vi.fn().mockResolvedValue({ id: "g1", email: null });
    const { controller } = makeController({ postJson });
    const assign = vi.fn();
    window.open = vi.fn(() => ({ location: { assign } }));
    globalThis.BroadcastChannel = class { close() {} };
    controller.startLichessOAuth();
    expect(window.open.mock.calls[0][0]).toBe("about:blank");
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/api/lichess/login"));
    delete globalThis.BroadcastChannel;
  });

  it("turns an account's 401 into the sign-in modal, but backs off right after a dismissal", () => {
    const { appState, controller, setStatus } = makeController({ api: vi.fn(async () => ({ id: "u1" })) });
    Object.assign(appState, { signedIn: true, guest: false });
    controller.handleAuthRequired();
    expect(overlays).toHaveLength(1);
    controller.handleAuthRequired();
    expect(overlays).toHaveLength(1);
    overlays[0].listeners.click({ target: { dataset: { action: "close" } } });
    controller.handleAuthRequired();
    expect(overlays).toHaveLength(1);
    expect(setStatus).toHaveBeenCalledWith(expect.stringContaining("Sign in"), { severity: "warning" });
  });
});

// A fake [popover]: showPopover/hidePopover and the toggle event openPopover listens for.
function popoverize(el) {
  const listeners = {};
  el.open = false;
  el.isConnected = true;
  el.hasAttribute ??= () => true;
  el.setAttribute ??= () => {};
  el.closest = () => null;
  el.matches = (sel) => sel === ":popover-open" && el.open;
  el.addEventListener = (name, fn) => (listeners[name] ||= new Set()).add(fn);
  el.removeEventListener = (name, fn) => listeners[name]?.delete(fn);
  el.showPopover = () => { el.open = true; };
  el.hidePopover = () => {
    el.open = false;
    for (const fn of [...(listeners.toggle || [])]) fn({ newState: "closed" });
  };
  el.contains = (node) => node === el || node?.inMenu === true;
  return el;
}

// M2: the account menu opened from the mobile More sheet takes focus, marks
// its trigger expanded, and hands focus back to that trigger on Escape-close.
describe("account menu focus", () => {
  function el(id, { visible = true } = {}) {
    const attrs = new Map();
    return {
      id,
      hidden: false,
      get innerHTML() { return this._html ?? ""; }, set innerHTML(value) { this._html = String(value); },
      textContent: "",
      title: "",
      style: {},
      classList: { add() {}, remove() {}, toggle() {} },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      removeAttribute: (k) => attrs.delete(k),
      hasAttribute: (k) => attrs.has(k),
      getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 100 }),
      getClientRects: () => (visible ? [{}] : []),
      isConnected: true,
      focus: vi.fn(),
    };
  }

  let els;
  let menu;
  let firstItem;
  beforeEach(() => {
    firstItem = { focus: vi.fn(), addEventListener: vi.fn(), dataset: {}, inMenu: true };
    menu = popoverize(el("account-menu"));
    menu.querySelector = () => firstItem;
    menu.querySelectorAll = () => [firstItem];
    els = new Map(
      ["account-chip", "account-label", "sheet-account", "sheet-account-label"].map((id) => [id, el(id)]),
    );
    els.set("account-menu", menu);
    globalThis.document = { getElementById: (id) => els.get(id) || null, addEventListener: vi.fn() };
    globalThis.window = { innerWidth: 390, innerHeight: 844 };
  });

  it("gives the sheet account item menu popup semantics only when signed in", () => {
    const { appState, controller } = makeController(), item = els.get("sheet-account");
    controller.renderAccountChip();
    expect(item.getAttribute("aria-haspopup")).toBe(null);
    appState.signedIn = true;
    appState.accountUsername = "alice";
    controller.renderAccountChip();
    expect(item.getAttribute("aria-haspopup")).toBe("menu");
    expect(item.getAttribute("aria-expanded")).toBe("false");
  });

  it("the page guest marker follows auth refresh through sign-in, sign-out and sign-in", async () => {
    const classes = new Set();
    document.body = { classList: { toggle: (name, on) => on ? classes.add(name) : classes.delete(name) } };
    const api = vi.fn().mockResolvedValueOnce({ id: "alice", email: "alice@example.com" }).mockResolvedValueOnce({})
      .mockResolvedValueOnce({ id: "bob", email: null }).mockResolvedValueOnce({ id: "bob", email: "bob@example.com" });
    const { appState, controller } = makeController({ api });
    controller.renderAccountChip();
    // Before the first session read `!signedIn` is unknown, not signed out.
    appState.authKnown = false;
    controller.renderAccountChip();
    expect(classes.has("is-guest")).toBe(false); appState.authKnown = true;
    controller.renderAccountChip();
    expect(classes.has("is-guest")).toBe(true);
    await controller.refreshAuthStatus();
    expect(classes.has("is-guest")).toBe(false);
    await controller.refreshAuthStatus();
    expect(classes.has("is-guest")).toBe(true);
    // A guest session is still a guest until it has an email.
    await controller.refreshAuthStatus();
    expect(classes.has("is-guest")).toBe(true);
    await controller.refreshAuthStatus();
    expect(classes.has("is-guest")).toBe(false);
  });

  it("moves focus into the menu and restores it to the sheet trigger on Escape-close", () => {
    const { appState, controller } = makeController();
    appState.signedIn = true;
    const item = els.get("sheet-account");
    controller.onAccountChipClick(null, { trigger: item });
    expect(menu.open).toBe(true);
    expect(firstItem.focus).toHaveBeenCalled();
    expect(item.getAttribute("aria-expanded")).toBe("true");
    expect(controller.isAccountMenuOpen()).toBe(true);

    // Escape: the browser hides the popover with focus still in it.
    document.activeElement = firstItem;
    menu.hidePopover();
    expect(menu.open).toBe(false);
    expect(item.getAttribute("aria-expanded")).toBe("false");
    expect(item.focus).toHaveBeenCalledTimes(1);
  });

  it("does not steal focus on an outside-click close or when the trigger is gone", () => {
    const { appState, controller } = makeController();
    appState.signedIn = true;
    const item = els.get("sheet-account");
    controller.onAccountChipClick(null, { trigger: item });
    // A press outside already moved focus where it landed.
    document.activeElement = { inMenu: false };
    menu.hidePopover();
    expect(item.focus).not.toHaveBeenCalled();

    const hiddenItem = el("sheet-account", { visible: false });
    els.set("sheet-account", hiddenItem);
    controller.onAccountChipClick(null, { trigger: hiddenItem });
    document.activeElement = firstItem;
    controller.closeAccountMenu();
    expect(hiddenItem.focus).not.toHaveBeenCalled();
    expect(hiddenItem.getAttribute("aria-expanded")).toBe("false");
  });
});

// L2: the desktop rail expands on hover/focus and collapses once the pointer
// or focus moves into the menu; the menu re-anchors on every rail resize so it
// never hangs at the expanded (204px) rail edge.
describe("account menu follows the rail", () => {
  let observers;
  let chipRight;
  let menu;
  let chip;
  let rail;
  beforeEach(() => {
    observers = [];
    globalThis.ResizeObserver = class {
      constructor(cb) {
        this.cb = cb;
        this.targets = [];
        this.disconnected = false;
        observers.push(this);
      }
      observe(t) { this.targets.push(t); }
      disconnect() { this.disconnected = true; }
    };
    chipRight = 196;
    rail = { id: "rail" };
    const attrs = new Map();
    chip = {
      id: "account-chip",
      hidden: false,
      style: {},
      classList: { add() {}, remove() {}, toggle() {} },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      removeAttribute: (k) => attrs.delete(k),
      getBoundingClientRect: () => ({ left: 8, right: chipRight, top: 840, bottom: 876, width: chipRight - 8, height: 36 }),
      getClientRects: () => [{}],
      closest: (sel) => (sel === ".rail" ? rail : null),
      focus: vi.fn(),
    };
    const firstItem = { focus: vi.fn(), addEventListener: vi.fn(), dataset: {} };
    menu = popoverize({
      id: "account-menu",
      get innerHTML() { return this._html ?? ""; }, set innerHTML(value) { this._html = String(value); },
      style: {},
      getBoundingClientRect: () => ({ width: 200, height: 160 }),
      querySelector: () => firstItem,
      querySelectorAll: () => [firstItem],
    });
    const els = new Map([["account-chip", chip], ["account-menu", menu]]);
    globalThis.document = { getElementById: (id) => els.get(id) || null, addEventListener: vi.fn() };
    globalThis.window = { innerWidth: 1440, innerHeight: 900 };
  });
  afterEach(() => {
    delete globalThis.ResizeObserver;
  });

  it("re-anchors beside the collapsed rail and stops observing on close", () => {
    const { appState, controller } = makeController();
    appState.signedIn = true;
    controller.onAccountChipClick();
    expect(menu.style.left).toBe("204px");
    expect(observers).toHaveLength(1);
    expect(observers[0].targets).toEqual([rail]);
    expect(chip.getAttribute("aria-expanded")).toBe("true");

    // Rail collapses to its 60px track: chip right edge 52 → menu at 60.
    chipRight = 52;
    observers[0].cb();
    expect(menu.style.left).toBe("60px");
    expect(menu.style.top).toBe(`${876 - 160}px`);
    expect(chip.getAttribute("aria-expanded")).toBe("true");

    controller.closeAccountMenu();
    expect(observers[0].disconnected).toBe(true);
    chipRight = 196;
    observers[0].cb();
    expect(menu.style.left).toBe("60px");
  });

  it("does not observe anything for a trigger outside the rail (mobile sheet)", () => {
    const { appState, controller } = makeController();
    appState.signedIn = true;
    const sheetItem = { ...chip, closest: () => null, getBoundingClientRect: () => ({ width: 0 }) };
    controller.onAccountChipClick(sheetItem, { trigger: chip });
    expect(observers).toHaveLength(0);
  });
});
