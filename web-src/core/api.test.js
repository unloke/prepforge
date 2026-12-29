// Which account a request belongs to: the page's, even after another tab of the
// same browser signed someone else in (the session cookie is shared).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_HEADER, api, keepaliveHeaders, postJson } from "./api.js";
import { appState } from "./state.js";
import { classifySyncError } from "../sync-errors.js";

const reply = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, text: async () => JSON.stringify(body) });

describe("the page's account on each request", () => {
  beforeEach(() => {
    globalThis.document = { cookie: "pf_csrf=token" };
    globalThis.fetch = vi.fn(async () => reply(200, {}));
  });
  afterEach(() => {
    appState.accountUserId = null;
    vi.unstubAllGlobals();
    delete globalThis.document;
    delete globalThis.fetch;
  });
  const sent = () => globalThis.fetch.mock.calls.at(-1)[1].headers;

  it("goes with every write, and with the last requests of a closing page", async () => {
    appState.accountUserId = "ann";
    await postJson("/api/build/add-moves", {});
    expect(sent()[ACCOUNT_HEADER]).toBe("ann");
    expect(keepaliveHeaders()).toEqual({ "Content-Type": "application/json", "X-CSRF-Token": "token", [ACCOUNT_HEADER]: "ann" });
  });

  it("names no account for a visitor", async () => {
    await postJson("/api/auth/guest", {});
    expect(ACCOUNT_HEADER in sent()).toBe(false);
  });

  it("a refusal pauses for sign-in and keeps the edit", async () => {
    appState.accountUserId = "ann";
    globalThis.fetch = vi.fn(async () => reply(401, { detail: "not authenticated" }));
    const error = await api("/api/build/add-moves", { method: "POST" }).catch((e) => e);
    expect(classifySyncError(error)).toMatchObject({ kind: "auth", pauseForAuth: true, retriable: true });
  });
});
