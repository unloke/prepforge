import { describe, expect, it } from "vitest";
import { addMembersHtml, createTeamInvite, inviteUrl } from "./team-invite.js";

const KEEP = { exists: true, code: "KEEP", url: "/?join=KEEP", created_at: "2026-09-01T00:00:00+00:00", expires_at: null };

function setup(status, { yes = true, clipboard = true } = {}) {
  const calls = [], copied = [], confirms = [];
  const invite = createTeamInvite("t1", {
    origin: "https://app.test",
    api: async (path, { method = "GET" } = {}) => { calls.push([method, path]); return method === "GET" ? status : null; },
    postJson: async (path, body) => { calls.push(["POST", path, body]); return { code: "NEW", url: "/?join=NEW", expires_at: null }; },
    copyText: async (text) => { if (!clipboard) throw new Error("denied"); copied.push(text); },
    confirm: async (options) => { confirms.push(options); return yes; },
  });
  return { invite, calls, copied, confirms };
}

describe("the invite link", () => {
  it("is read, never changed, when the dialog opens, and copied as it stands", async () => {
    const h = setup(KEEP);
    await h.invite.load();
    expect(await h.invite.copy()).toBe(true);
    expect(h.copied).toEqual(["https://app.test/?join=KEEP"]);
    expect(h.calls).toEqual([["GET", "/api/teams/t1/invite"]]);
  });

  it("is made by the first copy, without a question", async () => {
    const h = setup({ exists: false });
    await h.invite.load();
    expect(h.invite.url).toBeNull();
    await h.invite.copy();
    expect(h.copied).toEqual(["https://app.test/?join=NEW"]);
    expect(h.confirms).toEqual([]);
  });

  it("stays shown when the browser refuses the clipboard", async () => {
    const h = setup({ exists: false }, { clipboard: false });
    await h.invite.load();
    expect(await h.invite.copy()).toBe(false);
    expect(h.invite.url).toBe("https://app.test/?join=NEW");
  });

  it("is replaced or turned off only after a yes", async () => {
    const no = setup(KEEP, { yes: false });
    await no.invite.load();
    expect([await no.invite.renew(), await no.invite.revoke()]).toEqual([false, false]);
    expect(no.confirms).toHaveLength(2);
    expect(no.calls).toHaveLength(1);
    expect(no.invite.url).toBe("https://app.test/?join=KEEP");

    const yes = setup(KEEP);
    await yes.invite.load();
    expect(await yes.invite.renew()).toBe(true);
    expect(yes.invite.url).toBe("https://app.test/?join=NEW");
    expect(await yes.invite.revoke()).toBe(true);
    expect(yes.calls.at(-1)).toEqual(["DELETE", "/api/teams/t1/invite"]);
    expect(yes.invite.url).toBeNull();
  });

  it("keeps an absolute address", () => {
    expect(inviteUrl("https://app.test", { exists: true, url: "https://other.test/?join=X" })).toBe("https://other.test/?join=X");
    expect(inviteUrl("https://app.test", { exists: false })).toBeNull();
  });
});

describe("the dialog", () => {
  it("holds both ways to add someone, each with one button, and closes from its title", () => {
    for (const url of [null, "https://app.test/?join=X"]) {
      const body = String(addMembersHtml({ url, status: {} }));
      expect(body.match(/class="btn primary"/g)).toHaveLength(1);
      expect(body).toMatch(/modal-title">Add members<button[^>]*data-act="close"[^>]*aria-label="Close"/);
      expect(body).toContain('aria-label="Lichess username"');
      expect(body.includes('data-act="revoke"')).toBe(!!url);
    }
  });

  it("adds someone by name as a member", async () => {
    const h = setup(KEEP);
    await h.invite.add("Mira_C");
    expect(h.calls).toEqual([["POST", "/api/teams/t1/members", { lichess_username: "Mira_C", role: "member" }]]);
  });
});
