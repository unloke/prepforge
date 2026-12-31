import { afterEach, describe, expect, it, vi } from "vitest";
import { createAccountSection } from "./settings-account.js";

function setup({ appState, api } = {}) {
  const body = { get innerHTML() { return this._html ?? ""; }, set innerHTML(value) { this._html = String(value); }, addEventListener: vi.fn() };
  globalThis.document = {
    getElementById: (id) => (id === "settings-account-body" ? body : null),
  };
  const download = vi.fn();
  const calls = [];
  const section = createAccountSection({
    appState,
    api:
      api ||
      (async (path) => {
        calls.push(path);
        if (path === "/api/account/export") return new Blob(['{"account":{"id":"u1"}}'], {type:"application/json"});
        return {};
      }),
    postJson: async (path) => {
      calls.push(path);
      return {};
    },
    setStatus: vi.fn(),
    showConfirmModal: vi.fn(),
    download,
  });
  return { section, body, download, calls };
}

afterEach(() => {
  delete globalThis.document;
});

function nodeStub() {
  return {
    textContent: "",
    hidden: false,
    disabled: false,
    value: "",
    name: "",
    focus: vi.fn(),
    select: vi.fn(),
    addEventListener: vi.fn(),
  };
}
describe("Settings → Account", () => {
  it("offers sign-in to a guest and asks the server nothing", async () => {
    const { section, body, calls } = setup({ appState: { signedIn: false } });
    await section.refresh();
    expect(String(body.innerHTML)).toContain('data-acct="signin"');
    expect(String(body.innerHTML)).toContain("Sign in");
    expect(String(body.innerHTML)).toContain('data-acct="register"');
    expect(String(body.innerHTML)).toContain("Create account");
    expect(String(body.innerHTML)).not.toContain('data-acct="delete"');
    expect(calls).toEqual([]);
  });

  it("shows profile, export and delete for a password account", async () => {
    const { section, body } = setup({
      appState: {
        signedIn: true,
        account: { email: "a@b.com", displayName: "", hasPassword: true },
      },
    });
    await section.refresh();
    expect(String(body.innerHTML)).toContain("a@b.com");
    expect(String(body.innerHTML)).not.toContain("Google");
    expect(String(body.innerHTML)).not.toContain("plan");
    expect(String(body.innerHTML)).not.toContain("acct-tag");
    expect(String(body.innerHTML)).toContain('data-acct="password"');
    expect(String(body.innerHTML)).toContain('data-acct="export"');
    expect(String(body.innerHTML)).toContain('data-acct="signout"');
    expect(String(body.innerHTML)).toContain('data-acct="delete"');
  });

  it("hides Change password for a Google-only account", async () => {
    const { section, body } = setup({
      appState: {
        signedIn: true,
        account: { email: "g@b.com", displayName: "G", hasPassword: false },
      },
    });
    await section.refresh();
    expect(String(body.innerHTML)).toContain("Google");
    expect(String(body.innerHTML)).not.toContain('data-acct="password"');
  });

  it("escapes the email and display name", async () => {
    const { section, body } = setup({
      appState: {
        signedIn: true,
        account: { email: "<x>@b.com", displayName: "<img>", hasPassword: true },
      },
    });
    await section.refresh();
    expect(String(body.innerHTML)).not.toContain("<img>");
    expect(String(body.innerHTML)).toContain("&lt;img&gt;");
  });

  it("downloads the export bundle as a dated JSON file", async () => {
    const { section, download } = setup({
      appState: { signedIn: true, account: { email: "a@b.com", hasPassword: true } },
    });
    await section.actions.export();
    expect(download).toHaveBeenCalledTimes(1);
    const [data, name] = download.mock.calls[0];
    expect(data).toBeInstanceOf(Blob);
    expect(await data.text()).toBe('{"account":{"id":"u1"}}');
    expect(name).toMatch(/^prepforge-export-\d{4}-\d{2}-\d{2}\.json$/);
  });

  it("asks for the password only when the email changes, and only of a password account", async () => {
    const inputs = [];
    const ok = nodeStub();
    const overlay = {
      set innerHTML(value) {
        this.html = String(value);
        inputs.push(...[...this.html.matchAll(/<input name="(\w+)"[^>]* value="([^"]*)"/g)]
          .map(([, name, value]) => ({ ...nodeStub(), name, value })));
      },
      listeners: {},
      querySelector: (sel) => (sel === '[data-form="ok"]' ? ok : inputs.find((i) => sel.includes(`"${i.name}"`)) || nodeStub()),
      querySelectorAll: () => inputs,
      addEventListener(name, fn) { this.listeners[name] = fn; },
      removeEventListener: vi.fn(), setAttribute: vi.fn(), hasAttribute: () => true, showModal: vi.fn(), close: vi.fn(), remove: vi.fn(),
    };
    globalThis.document = {
      getElementById: () => null, createElement: () => overlay, body: { append: vi.fn() },
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    };
    const postJson = vi.fn().mockResolvedValue({ email: "typo@b.com" });
    const appState = { signedIn: true, account: { email: "tpyo@b.com", displayName: "Al", hasPassword: true } };
    const section = createAccountSection({
      appState, postJson, api: async () => ({ display_name: "Al" }), setStatus: vi.fn(), showConfirmModal: vi.fn(),
    });
    const done = section.actions.rename();
    const field = (name) => inputs.find((i) => i.name === name);
    const label = { hidden: true };
    field("current_password").closest = () => label;
    field("email").value = "Tpyo@b.com";
    overlay.listeners.input();
    expect(label.hidden).toBe(true);
    field("email").value = "typo@b.com";
    overlay.listeners.input();
    expect(label.hidden).toBe(false);
    const press = ok.addEventListener.mock.calls[0][1];
    await press();
    expect(postJson).not.toHaveBeenCalled();
    field("current_password").value = "audit-pass";
    await press();
    await done;
    expect(postJson).toHaveBeenCalledWith("/api/auth/email", { email: "typo@b.com", current_password: "audit-pass" });
    expect(appState.account.email).toBe("typo@b.com");
  });

  // The API caps passwords at 200 chars (ChangePasswordRequest). Without the
  // matching maxlength, a long passphrase passed client validation and came back
  // as a bare "Request failed (422)" that names no field.
  it("caps the password inputs at the API's 200-character limit", async () => {
    const created = [];
    const overlay = {
      className: "",
      get innerHTML() { return this._html ?? ""; }, set innerHTML(value) { this._html = String(value); },
      querySelector: vi.fn(() => nodeStub()),
      querySelectorAll: vi.fn(() => []),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      setAttribute: vi.fn(),
      hasAttribute: () => true,
      showModal: vi.fn(),
      remove: vi.fn(),
    };
    globalThis.document = {
      getElementById: () => null,
      createElement: () => {
        created.push(overlay);
        return overlay;
      },
      body: { append: vi.fn() },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    const section = createAccountSection({
      appState: { signedIn: true, account: { email: "a@b.com", hasPassword: true } },
      api: async () => ({}),
      postJson: async () => ({}),
      setStatus: vi.fn(),
      showConfirmModal: vi.fn(),
    });
    section.actions.password();
    await Promise.resolve();
    const html = created.map((o) => o.innerHTML).join("");
    expect(String(html)).toContain('maxlength="200"');
    // All three password inputs are capped, not just one.
    expect(String(html).match(/maxlength="200"/g)).toHaveLength(3);
  });

  it("asks for the password before deleting an account that has one", async () => {
    for (const [hasPassword, field] of [[true, "current_password"], [false, "confirm"]]) {
      const created = [];
      const node = () => ({ ...nodeStub(), showModal: vi.fn(), hasAttribute: () => true, removeEventListener: vi.fn(), querySelector: () => nodeStub(), querySelectorAll: () => [] });
      globalThis.document = {
        getElementById: () => null, createElement: () => { const el = node(); created.push(el); return el; },
        body: { append: vi.fn() }, addEventListener: vi.fn(), removeEventListener: vi.fn(),
      };
      const section = createAccountSection({
        appState: { signedIn: true, accountUserId: "u1", account: { email: "a@b.com", hasPassword } },
        api: async () => ({}), postJson: async () => ({}), setStatus: vi.fn(), showConfirmModal: async () => true,
      });
      section.actions.delete();
      await new Promise((resolve) => setTimeout(resolve));
      const dialog = created.map((el) => String(el.innerHTML)).join("");
      expect([...dialog.matchAll(/<input name="(\w+)"/g)].map(([, name]) => name)).toEqual([field]);
    }
  });
});
