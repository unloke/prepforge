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
    expect(String(body.innerHTML)).toContain("Sign in to PrepForge");
    expect(String(body.innerHTML)).toContain('data-acct="register"');
    expect(String(body.innerHTML)).toContain("Create PrepForge account");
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
    // The sign-in method is the same kind of label as every other Settings
    // chip, so it shares the one pill (measured: 18px, 4px radius).
    expect(String(body.innerHTML)).toContain('<span class="status-pill">Email sign-in</span>');
    expect(String(body.innerHTML)).not.toContain("plan");
    expect(String(body.innerHTML)).not.toContain("acct-tag");
    expect(String(body.innerHTML)).toContain('data-acct="password"');
    expect(String(body.innerHTML)).toContain('data-acct="export"');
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
});
