import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSettingsView } from "./settings.js";

function makeSettingsView(overrides = {}) {
  const elements = {};
  const listeners = {};
  const listChildren = [];
  globalThis.location = { hash: "" };
  globalThis.window = { addEventListener() {} };
  globalThis.document = {
    getElementById: (id) => elements[id] ?? null,
    querySelector: (sel) => (sel === ".settings-nav" ? { addEventListener() {}, querySelectorAll: () => [] } : null),
    querySelectorAll: () => [],
    addEventListener: vi.fn(),
  };
  elements["settings-lichess-accounts"] = {
    get innerHTML() { return this._html ?? ""; }, set innerHTML(value) { this._html = String(value); },
    addEventListener: (name, handler) => {
      listeners[name] = handler;
    },
    querySelectorAll: () => [],
    querySelector: (sel) => (sel === ".settings-nav" ? { addEventListener() {}, querySelectorAll: () => [] } : null),
  };
  elements["settings-link-lichess"] = { addEventListener: vi.fn() };
  const appState = { lichessUsername: null, lichessAccounts: [], ...(overrides.appState || {}) };
  const view = createSettingsView({
    appState,
    setStatus: vi.fn(),
    saveSettings: vi.fn(),
    loadSettings: vi.fn(),
    pref: () => "system",
    setPref: vi.fn(),
    effectiveMaiaRating: () => 1500,
    effectiveStockfishDepth: () => 16,
    maiaFallbackRating: 1500,
    getSharedMaia3Provider: () => ({ state: "ready", info: {} }),
    disposeSharedMaia3Provider: vi.fn(),
    showConfirmModal: vi.fn().mockResolvedValue(true),
    startFen: "startpos",
    api: async () => overrides.apiResponse ?? { linked: false, username: null, accounts: [] },
    postJson: async () => ({}),
    startLichessOAuth: vi.fn(),
    onAccountsChanged: vi.fn(),
    ...(overrides.view || {}),
  });
  view.bind();
  return { appState, elements, listChildren, listeners, view };
}

describe("settings connections", () => {
  beforeEach(() => {
    delete globalThis.document;
  });

  it("renders linked accounts with the primary marked", async () => {
    const { elements, view } = makeSettingsView({
      apiResponse: {
        linked: true,
        username: "account_a",
        accounts: [
          { id: "a", username: "account_a", is_primary: true },
          { id: "b", username: "account_b", is_primary: false },
        ],
      },
    });

    await view.refreshConnections();

    const html = elements["settings-lichess-accounts"].innerHTML;
    expect(String(html)).toContain("account_a");
    // No redundant Lichess site pill beside the username — every row is Lichess.
    expect(String(html)).not.toContain('<span class="status-pill">Lichess</span>');
    expect(String(html)).toContain('class="conn-primary">Primary</span>');
    expect(String(html)).not.toContain("account_a — Primary");
    expect(String(html)).toContain("account_b");
    expect(String(html)).toContain('data-account-id="b"');
    expect(String(html)).toContain('data-conn-action="menu"');
    expect(String(html)).toContain('aria-label="Account actions for account_b"');
    expect(String(html).match(/data-conn-action="primary"/g) || []).toHaveLength(1);
    expect(String(html)).toContain('data-conn-action="unlink"');
  });

  it("distinguishes failed reads from empty accounts and retries in place", async () => {
    let resolve;
    const api = vi.fn().mockRejectedValueOnce(new Error("Service unavailable"))
      .mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    const { elements, listeners, view } = makeSettingsView({
      appState: { signedIn: true, lichessUsername: "cached_name", lichessAccounts: undefined }, view: { api },
    });
    await view.renderConnections();
    const list = elements["settings-lichess-accounts"];
    expect(list.innerHTML).toContain("Couldn't load linked accounts.");
    expect(list.innerHTML).not.toContain("No Lichess account linked yet");
    expect(elements["settings-link-lichess"].hidden).toBe(true);

    listeners.click({ target: { closest: () => ({ dataset: { connAction: "retry" } }) } });
    expect(list.innerHTML).toContain("Checking linked accounts");
    await view.refreshConnections(); // a repeated press must not start another read
    expect(api).toHaveBeenCalledTimes(2);
    resolve({ accounts: [] });
    await new Promise((r) => setTimeout(r, 0));
    expect(list.innerHTML).toContain("No Lichess account linked yet");
    expect(elements["settings-link-lichess"].hidden).toBe(false);
  });

  it("keeps linked identities visible while a refresh fails and recovers", async () => {
    const api = vi.fn().mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ accounts: [{ id: "b", username: "new_account" }] });
    const { elements, appState, view } = makeSettingsView({
      appState: { signedIn: true, lichessAccounts: [{ id: "a", username: "known_account" }] },
      view: { api },
    });
    await view.refreshConnections();
    expect(elements["settings-lichess-accounts"].innerHTML).toContain("known_account");
    expect(elements["settings-lichess-accounts"].innerHTML).toContain("Couldn't load linked accounts.");
    expect(appState.lichessAccounts[0].id).toBe("a");
    await view.refreshConnections();
    expect(elements["settings-lichess-accounts"].innerHTML).toContain("new_account");
    expect(elements["settings-lichess-accounts"].innerHTML).not.toContain("Couldn't load");
    expect(appState.lichessUsername).toBe("new_account");
  });

  it("sets a new primary through the API and refreshes", async () => {
    const postJson = vi.fn().mockResolvedValue({});
    const api = vi
      .fn()
      .mockResolvedValueOnce({
        linked: true,
        username: "account_a",
        accounts: [
          { id: "a", username: "account_a", is_primary: true },
          { id: "b", username: "account_b", is_primary: false },
        ],
      })
      .mockResolvedValue({
        linked: true,
        username: "account_b",
        accounts: [
          { id: "a", username: "account_a", is_primary: false },
          { id: "b", username: "account_b", is_primary: true },
        ],
      });
    const setStatus = vi.fn();
    const onAccountsChanged = vi.fn();
    const showConfirmModal = vi.fn().mockResolvedValue(true);
    const { appState, elements, listeners, view } = makeSettingsView({
      view: { api, postJson, setStatus, onAccountsChanged, showConfirmModal },
    });

    await view.refreshConnections();
    expect(appState.lichessUsername).toBe("account_a");

    listeners.click({
      target: {
        closest(selector) {
          if (selector === "[data-conn-action]") return { dataset: { connAction: "primary" } };
          if (selector === "[data-account-id]")
            return {
              dataset: { accountId: "b" },
              querySelector: () => null,
            };
          return null;
        },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(postJson).toHaveBeenCalledWith("/api/lichess/primary", { account_id: "b" });
    expect(appState.lichessUsername).toBe("account_b");
    expect(onAccountsChanged).toHaveBeenCalled();
    const html = elements["settings-lichess-accounts"].innerHTML;
    expect(String(html)).toContain("account_b");
    expect(String(html)).toContain('class="conn-primary">Primary</span>');
    expect(String(html)).not.toContain("account_b — Primary");
  });

  it("unlinks through the CSRF-aware api DELETE path", async () => {
    const api = vi
      .fn()
      .mockResolvedValueOnce({
        linked: true,
        username: "account_a",
        accounts: [{ id: "a", username: "account_a", is_primary: true }],
      })
      .mockResolvedValueOnce({})
      .mockResolvedValue({ linked: false, username: null, accounts: [] });
    const { listeners, view } = makeSettingsView({ view: { api } });
    await view.refreshConnections();

    listeners.click({
      target: {
        closest(selector) {
          if (selector === "[data-conn-action]") return { dataset: { connAction: "unlink" } };
          if (selector === "[data-account-id]") return { dataset: { accountId: "a" } };
          return null;
        },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(api).toHaveBeenCalledWith("/api/lichess/a", { method: "DELETE" });
  });
});
