import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { html } from "../html.js";

import { createDashboardView } from "./dashboard.js";
import { asSlices } from "../state/as-slices.fixture.js";

// Library load failures (/api/dashboard or /api/repertoires) share one
// composition: the empty layout (is-empty + is-error on .lib-list, no filter
// chips / column header / row hint), an explicit role=alert error card with a
// Retry, no Today strip or steps. The page says it once: no second message in a
// toast, and none in the Today strip when the list failed too.

function classList() {
  const set = new Set();
  return {
    set,
    toggle: (name, on) => (on ? set.add(name) : set.delete(name)),
    contains: (name) => set.has(name),
  };
}

function makeEl(extra = {}) {
  return {
    hidden: false,
    children: [],
    get innerHTML() { return this._html ?? ""; }, set innerHTML(value) { this._html = String(value); },
    textContent: "",
    querySelectorAll: vi.fn(() => []),
    querySelector: vi.fn(() => null),
    addEventListener: vi.fn(),
    setAttribute: vi.fn(),
    removeAttribute: vi.fn(),
    ...extra,
  };
}

const DASHBOARD = {
  streak: { current: 1, best: 2, trained_today: false },
  due_reviews: 0,
  due_soon: 0,
  repertoires: 1,
};
const REPS = {
  repertoires: [{ id: "rep-1", name: "e4", color: "white", is_active: true, health: null }],
};

describe("Library error state", () => {
  let container;
  let card;
  let today;
  let steps;
  let cols;
  let count;
  let statuses;
  let refreshStatus;
  let api;
  let view;

  function build(apiImpl) {
    api = vi.fn(apiImpl);
    statuses = [];
    view = createDashboardView({
      ...asSlices({ signedIn: true, teams: [{ id: "t" }], pendingRepDeletes: new Set() }), 
      api,
      postJson: vi.fn(),
      setStatus: (m) => statuses.push(["status", m]),
      setStatusError: (m) => statuses.push(["error", m]),
      playerDayQuery: () => "local_date=2026-09-29&utc_offset=0",
      openTrain: vi.fn(),
      editRepertoire: vi.fn(),
      openRepertoireContextMenu: vi.fn(),
      createRepertoirePrompt: vi.fn(),
      hydrateBuild: vi.fn(),
      showInputModal: vi.fn(),
      promptImportRepertoireFromPgn: vi.fn(),
      ensureSession: vi.fn(async () => true),
      goToView: vi.fn(),
    });
  }

  beforeEach(() => {
    container = makeEl({ closest: () => null });
    refreshStatus = makeEl({ hidden: true });
    card = makeEl({ classList: classList() });
    today = makeEl({ hidden: false, get innerHTML() { return this._html ?? "<b>stale</b>"; }, set innerHTML(value) { this._html = String(value); } });
    steps = makeEl({ hidden: false, get innerHTML() { return this._html ?? "<b>stale</b>"; }, set innerHTML(value) { this._html = String(value); } });
    cols = makeEl({ hidden: false });
    count = makeEl({ hidden: false, textContent: "3" });
    const els = new Map([
      ["dashboard-repertoires", container],
      ["library-refresh-status", refreshStatus],
      ["dashboard-today", today],
      ["dashboard-steps", steps],
      ["lib-cols", cols],
      ["dashboard-rep-count", count],
    ]);
    globalThis.document = {
      getElementById: (id) => els.get(id) || (id === "dashboard-train-now" ? makeEl() : null),
      querySelector: (sel) => (sel === "#view-dashboard .lib-list" ? card : null),
      querySelectorAll: () => [],
    };
  });

  afterEach(() => {
    delete globalThis.document;
  });

  function expectErrorComposition(message) {
    expect(String(container.innerHTML)).toContain('data-testid="library-list-error"');
    expect(String(container.innerHTML)).toContain('role="alert"');
    expect(String(container.innerHTML)).toContain(message);
    expect(String(container.innerHTML)).toContain('data-lib-action="retry-list"');
    expect(String(container.innerHTML)).not.toContain("lib-row");
    expect(card.classList.contains("is-empty")).toBe(true);
    expect(card.classList.contains("is-error")).toBe(true);
    expect(cols.hidden).toBe(true);
    expect(count.hidden).toBe(true);

  }

  it("usable rows do not wait for statistics or team names", async () => {
    let finishStats, finishTeams;
    const statistics = new Promise((resolve) => { finishStats = resolve; });
    const teams = new Promise((resolve) => { finishTeams = resolve; });
    build((url) => String(url).startsWith("/api/dashboard") ? statistics : url === "/api/teams" ? teams : Promise.resolve(REPS));
    const pending = view.loadDashboard();
    await vi.waitFor(() => expect(String(container.innerHTML)).toContain('data-repertoire-id="rep-1"'));
    finishStats(DASHBOARD); await pending;
    finishTeams({teams: []});
    await view.loadDashboardRepertoires();
    expect(api.mock.calls.filter(([url]) => url === "/api/teams")).toHaveLength(1);
  });

  it("/api/dashboard failure renders the error card and never reports Ready", async () => {
    build(async (url) => {
      if (String(url).startsWith("/api/dashboard")) throw new Error("dashboard 500");
      return REPS;
    });
    await expect(view.loadDashboard()).rejects.toThrow("dashboard 500");
    expect(String(container.innerHTML)).toContain('data-repertoire-id="rep-1"');
    // One alert in the strip, with the server message and the retry; the raw
    // markup used to render the message twice and without a role.
    expect(today.hidden).toBe(false);
    expect(String(today.innerHTML)).toContain('data-testid="today-error"');
    expect(String(today.innerHTML)).toContain("Try again");
    expect(String(today.innerHTML)).toContain('role="alert"');
    expect(String(today.innerHTML)).toContain("dashboard 500");
    expect(String(today.innerHTML).match(/dashboard 500/g)).toHaveLength(1);
    expect(String(today.innerHTML).match(/role="alert"/g)).toHaveLength(1);
    expect(String(today.innerHTML)).toContain('data-today-retry');
    expect(api).toHaveBeenCalledWith("/api/repertoires");
    expect(statuses).not.toContainEqual(["status", "Ready"]);
  });

  it("/api/repertoires failure renders the same card and never reports Ready", async () => {
    build(async (url) => {
      if (String(url).startsWith("/api/dashboard")) return DASHBOARD;
      throw new Error("repertoires 502");
    });
    await expect(view.loadDashboard()).rejects.toThrow("repertoires 502");
    expectErrorComposition("repertoires 502");
    expect(statuses).not.toContainEqual(["status", "Ready"]);
  });

  it("the first-load skeleton state (is-loading from index.html) clears on success and on failure", async () => {
    build(async (url) => {
      if (String(url).startsWith("/api/dashboard")) return DASHBOARD;
      return REPS;
    });
    card.classList.set.add("is-loading");
    // The skeleton ships in index.html, so a cold start must replace it.
    container.innerHTML = html`<div class="lib-row is-skeleton"></div>`;
    await view.loadDashboard();
    expect(card.classList.contains("is-loading")).toBe(false);
    expect(String(container.innerHTML)).not.toContain("is-skeleton");
    build(async () => {
      throw new Error("dashboard 500");
    });
    card.classList.set.add("is-loading");
    container.innerHTML = html`<div class="lib-row is-skeleton"></div>`;
    await expect(view.loadDashboard()).rejects.toThrow();
    expect(card.classList.contains("is-loading")).toBe(false);
    expect(String(container.innerHTML)).not.toContain("is-skeleton");
  });

  it("a background refresh clears its own error card without dismissing unrelated notices", async () => {
    let fail = true;
    build(async (url) => {
      if (String(url).startsWith("/api/dashboard")) return DASHBOARD;
      if (fail) throw new Error("repertoires 502");
      return REPS;
    });
    await expect(view.loadDashboard()).rejects.toThrow();
    fail = false;
    await view.loadDashboard();
    expect(card.classList.contains("is-error")).toBe(false);
    expect(card.classList.contains("is-empty")).toBe(false);
    expect(String(container.innerHTML)).toContain('data-repertoire-id="rep-1"');
    expect(statuses).not.toContainEqual(["status", "Ready"]);
  });

  it("the Retry button reruns the load and shows a repeated failure", async () => {
    build(async () => { throw new Error("still down"); });
    view.bind();
    await expect(view.loadDashboard()).rejects.toThrow();
    const onClick = container.addEventListener.mock.calls.find(([t]) => t === "click")[1];
    const retryBtn = { dataset: { libAction: "retry-list" } };
    onClick({ target: { closest: () => retryBtn } });
    // Both reads had failed, so the one Retry asks for both.
    await vi.waitFor(() => expect(api.mock.calls.filter(([u]) => String(u).startsWith("/api/dashboard"))).toHaveLength(2));
    await vi.waitFor(() => expectErrorComposition("still down"));
  });

  it("a lost connection is named once on the page, not in every panel and a toast", async () => {
    build(async () => { throw new Error("You're offline."); });
    await expect(view.loadDashboard()).rejects.toThrow();
    const page = [container, today, refreshStatus].filter((el) => !el.hidden).map((el) => String(el.innerHTML)).join("");
    expect(page.match(/You(?:'|&#39;)re offline/g)).toHaveLength(1);
    expect(statuses.filter(([kind]) => kind === "error")).toEqual([]);
  });
  // Background refresh (loadDashboardRepertoires after CRUD elsewhere) keeps
  // the page composition: only the list shows a scoped error + Retry.
  describe("background refresh failure", () => {
    it("keeps Today / Get started and shows a scoped list error, without a toast", async () => {
      let failList = false;
      build(async (url) => {
        if (String(url).startsWith("/api/dashboard")) return { ...DASHBOARD, repertoires: 0 };
        if (failList) throw new Error("refresh 503");
        return REPS;
      });
      await view.loadDashboard();
      const todayHtml = String(today.innerHTML);
      const stepsHtml = String(steps.innerHTML);
      expect(steps.hidden).toBe(false);
      expect(String(stepsHtml)).not.toBe("");

      failList = true;
      await expect(view.loadDashboardRepertoires()).resolves.toBe(false);
      expect(String(container.innerHTML)).toContain('data-repertoire-id="rep-1"');
      expect(refreshStatus.hidden).toBe(false);
      expect(String(refreshStatus.innerHTML)).toContain("refresh 503");
      expect(String(refreshStatus.innerHTML)).toContain("Retry");
      expect(card.classList.contains("is-error")).toBe(false);
      expect(cols.hidden).toBe(false);
      expect(today.hidden).toBe(false);
      expect(String(today.innerHTML)).toBe(todayHtml);
      expect(steps.hidden).toBe(false);
      expect(String(steps.innerHTML)).toBe(stepsHtml);
      expect(statuses.filter(([kind]) => kind === "error")).toEqual([]);
    });

    it("the next successful refresh restores the list without touching Today / steps", async () => {
      let failList = false;
      build(async (url) => {
        if (String(url).startsWith("/api/dashboard")) return { ...DASHBOARD, repertoires: 0 };
        if (failList) throw new Error("refresh 503");
        return REPS;
      });
      await view.loadDashboard();
      const stepsHtml = String(steps.innerHTML);
      failList = true;
      await view.loadDashboardRepertoires();
      failList = false;
      await expect(view.loadDashboardRepertoires()).resolves.toBe(true);
      expect(String(container.innerHTML)).toContain('data-repertoire-id="rep-1"');
      expect(String(container.innerHTML)).not.toContain("library-list-error");
      expect(card.classList.contains("is-error")).toBe(false);
      expect(card.classList.contains("is-empty")).toBe(false);
      expect(cols.hidden).toBe(false);
      expect(today.hidden).toBe(false);
      expect(steps.hidden).toBe(false);
      expect(String(steps.innerHTML)).toBe(stepsHtml);
    });

    it("the scoped Retry reloads only the listing and reports Ready on success", async () => {
      let failList = true;
      build(async (url) => {
        if (String(url).startsWith("/api/dashboard")) return DASHBOARD;
        if (failList) throw new Error("refresh 503");
        return REPS;
      });
      view.bind();
      await view.loadDashboardRepertoires();
      failList = false;
      const onClick = container.addEventListener.mock.calls.find(([t]) => t === "click")[1];
      const retryBtn = { dataset: { libAction: "retry-list" } };
      onClick({ target: { closest: () => retryBtn } });
      await vi.waitFor(() => expect(statuses.at(-1)).toEqual(["status", "Ready"]));
      expect(String(container.innerHTML)).toContain('data-repertoire-id="rep-1"');
      expect(api.mock.calls.some(([u]) => String(u).startsWith("/api/dashboard"))).toBe(false);
      expect(today.hidden).toBe(false);
    });

    it("a full-load /api/repertoires failure still uses the full error composition", async () => {
      build(async (url) => {
        if (String(url).startsWith("/api/dashboard")) return DASHBOARD;
        throw new Error("repertoires 502");
      });
      await expect(view.loadDashboard()).rejects.toThrow("repertoires 502");
      expectErrorComposition("repertoires 502");
    });
  });
});
