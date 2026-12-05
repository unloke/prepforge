import { describe, expect, it } from "vitest";

import {
  formatDay,
  inviteDialogBodyHtml,
  inviteDialogModel,
  paintTeamInviteFooter,
  resolveInviteUrl,
  runInviteDialog,
} from "./team-invite.js";

function makeUi(actions) {
  const rendered = [];
  let closed = false;
  return {
    rendered,
    get closed() {
      return closed;
    },
    render: (model) => rendered.push(model),
    nextAction: async () => (actions.length ? actions.shift() : null),
    selectUrl: () => {},
    close: () => {
      closed = true;
    },
  };
}

function makeDeps({ status, actions, confirmAnswers = [] }) {
  const calls = [];
  let current = status;
  const api = async (path, opts = {}) => {
    calls.push([opts.method || "GET", path]);
    if (opts.method === "DELETE") {
      current = { exists: false };
      return null;
    }
    return current;
  };
  const postJson = async (path) => {
    calls.push(["POST", path]);
    current = {
      exists: true,
      code: "NEWCODE",
      url: "/?join=NEWCODE",
      created_at: "2026-09-30T10:00:00+00:00",
      expires_at: null,
    };
    return { code: "NEWCODE", url: "/?join=NEWCODE", expires_at: null };
  };
  const copied = [];
  const confirms = [];
  const ui = makeUi(actions);
  return {
    calls,
    copied,
    confirms,
    ui,
    deps: {
      api,
      postJson,
      origin: "https://app.test",
      copyText: async (t) => copied.push(t),
      confirm: async (opts) => {
        confirms.push(opts);
        return confirmAnswers.length ? confirmAnswers.shift() : false;
      },
      setStatus: () => {},
      setStatusError: () => {},
      ui,
    },
  };
}

describe("invite line formatting", () => {
  it("dates in English whatever the browser locale", () => {
    expect(formatDay("2030-10-04T12:00:00Z")).toBe("Oct 4");
    expect(formatDay(null)).toBe("");
  });

  it("resolves active invite URLs from status payloads across reloads", () => {
    expect(resolveInviteUrl("https://app.test", { exists: true, url: "/?join=KEEP" })).toBe("https://app.test/?join=KEEP");
    expect(resolveInviteUrl("https://app.test", { exists: false })).toBeNull();
  });
});

describe("team invite dialog", () => {
  it("opening shows the active invite URL on every visit without rotating the link", async () => {
    const h = makeDeps({
      status: { exists: true, code: "KEEP", url: "/?join=KEEP", created_at: "2026-09-01T00:00:00+00:00" },
      actions: ["copy", "done"],
    });
    await runInviteDialog("t1", h.deps);
    expect(h.calls).toEqual([["GET", "/api/teams/t1/invite"]]);
    expect(h.ui.rendered[0].state).toBe("known");
    expect(h.ui.rendered[0].url).toBe("https://app.test/?join=KEEP");
    expect(h.copied).toEqual(["https://app.test/?join=KEEP"]);
    expect(h.ui.closed).toBe(true);
  });

  it("rotating over a live link asks for confirmation; cancelling keeps the old link", async () => {
    const h = makeDeps({
      status: { exists: true, code: "KEEP", url: "/?join=KEEP", created_at: "2026-09-01T00:00:00+00:00" },
      actions: ["generate", "done"],
      confirmAnswers: [false],
    });
    await runInviteDialog("t1", h.deps);
    expect(h.confirms).toHaveLength(1);
    expect(h.calls.some(([m]) => m === "POST")).toBe(false);
  });

  it("confirmed rotate mints, shows and copies the new link", async () => {
    const h = makeDeps({
      status: { exists: true, code: "OLD", url: "/?join=OLD", created_at: "2026-09-01T00:00:00+00:00" },
      actions: ["generate", "done"],
      confirmAnswers: [true],
    });
    await runInviteDialog("t1", h.deps);
    expect(h.calls.filter(([m]) => m === "POST")).toHaveLength(1);
    expect(h.copied).toEqual(["https://app.test/?join=NEWCODE"]);
    const last = h.ui.rendered.at(-1);
    expect(last.state).toBe("known");
    expect(last.url).toBe("https://app.test/?join=NEWCODE");
  });

  it("first link needs no confirmation", async () => {
    const h = makeDeps({ status: { exists: false }, actions: ["generate", "done"] });
    await runInviteDialog("t1", h.deps);
    expect(h.confirms).toHaveLength(0);
    expect(h.calls.filter(([m]) => m === "POST")).toHaveLength(1);
  });

  it("revoke is confirmed, then the dialog shows the no-link state", async () => {
    const h = makeDeps({
      status: { exists: true, code: "KEEP", url: "/?join=KEEP", created_at: null },
      actions: ["revoke", "done"],
      confirmAnswers: [true],
    });
    await runInviteDialog("t1", h.deps);
    expect(h.calls).toContainEqual(["DELETE", "/api/teams/t1/invite"]);
    expect(h.ui.rendered.at(-1).state).toBe("none");
  });

  it("carries one status line and no standing explanation", () => {
    for (const [status, url] of [
      [{ exists: false }, null],
      [{ exists: true, url: "/?join=X", created_at: "2026-09-01T00:00:00+00:00" }, "https://app.test/?join=X"],
    ]) {
      const model = inviteDialogModel({ status, url });
      expect(model.note.length).toBeLessThan(40);
      const markup = String(inviteDialogBodyHtml(model));
      expect(markup).not.toContain("anyone signed in who opens it");
      expect(markup).not.toContain("only shown once");
      if (model.state !== "known") expect(markup).not.toContain("data-invite-note");
    }
  });

  it("returns the last known status and paints inline Copy link in the footer", async () => {
    const minted = makeDeps({ status: { exists: false }, actions: ["generate", "done"] });
    const out = await runInviteDialog("t1", minted.deps);
    expect(out.exists).toBe(true);
    expect(out.url).toBe("/?join=NEWCODE");

    const copied = [];
    let copyFn = null;
    const foot = {
      hidden: true,
      innerHTML: "",
      querySelector: (sel) => (sel === "[data-invite-foot-copy]" ? { addEventListener: (_t, fn) => { copyFn = fn; } } : null),
    };
    paintTeamInviteFooter(foot, out, {
      origin: "https://app.test",
      copyText: (t) => copied.push(t),
    });
    expect(foot.hidden).toBe(false);
    expect(String(foot.innerHTML)).toContain("https://app.test/?join=NEWCODE");
    copyFn?.();
    await Promise.resolve();
    expect(copied).toEqual(["https://app.test/?join=NEWCODE"]);
  });

  it("Copy is the primary button and Revoke is a quiet secondary action", () => {
    const model = inviteDialogModel({
      status: { exists: true, url: "/?join=X", created_at: "2026-09-01T00:00:00+00:00" },
      url: "https://app.test/?join=X",
    });
    const primary = model.actions.filter((a) => a.kind === "primary");
    expect(primary.map((a) => a.id)).toEqual(["copy"]);
    expect(model.actions.find((a) => a.id === "revoke").kind).toBe("danger-quiet");
    const markup = inviteDialogBodyHtml(model);
    expect(String(markup)).toContain('class="btn primary" data-action="copy"');
    expect(String(markup)).toContain('class="btn danger-quiet" data-action="revoke"');
  });
});
