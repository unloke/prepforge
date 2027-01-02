// Build's Activity and discussion panels: an empty list says so instead of
// leaving a blank area (an empty array is truthy, so `[].map() || fallback`
// never reached the fallback).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dialogs = [];
vi.mock("../core/dialog.js", () => ({
  modalDialog: () => {
    const stub = () => ({ addEventListener() {}, dispatchEvent() {}, focus() {}, setSelectionRange() {}, value: "", disabled: false });
    let field, painted;
    const body = { get innerHTML() { return this._html ?? ""; }, set innerHTML(value) { this._html = String(value); }, querySelectorAll: () => [],
      // The reply box is a new one after each paint.
      querySelector(selector) {
        if (selector !== "textarea") return stub();
        if (painted !== this.innerHTML) [field, painted] = [stub(), this.innerHTML];
        return field;
      } };
    const dialog = { open: true, innerHTML: "", querySelector: (sel) => (sel === ".lineage-body" ? body : stub()), body };
    dialogs.push(dialog);
    return dialog;
  },
  openModal: () => () => {},
}));

import { createBuildCollaboration } from "./build-collaboration.js";
import { asSlices } from "../state/as-slices.fixture.js";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

function collaboration({ entries = [], threads = [] } = {}) {
  const appState = {
    ownerGeneration: 1, signedIn: true, sharedToken: null,
    build: { repertoire_id: "rep-1", revision: 3 },
    buildNodeById: new Map([["root", { id: "root", fen: START }]]),
    buildCurrentNodeId: "root",
  };
  const api = vi.fn(async (url) => (url.includes("/activity")
    ? { entries, unread_nodes: [], revision: 3, truncated: false }
    : { threads }));
  const collab = createBuildCollaboration({ ...asSlices(appState), api, postJson: vi.fn(), hydrateBuild: vi.fn(), selectBuildNode: vi.fn(), showInputModal: vi.fn(), miniBoard: () => "" });
  return { ...collab, appState };
}

beforeEach(() => { dialogs.length = 0; vi.stubGlobal("document", { getElementById: () => null, querySelectorAll: () => [] }); });
afterEach(() => vi.unstubAllGlobals());

it("an open discussion shows what somebody else wrote, and keeps the reply being typed", async () => {
  const threads = [{ id: "t1", position_key: START.split(" ").slice(0, 4).join(" "), fen: START, resolved: false,
    messages: [{ id: "m1", author: "Ann", body: "First", created_at: "2026-12-01T00:00:00Z" }] }];
  const entries = [{ revision: 3, kind: "discussion" }];
  const { openDiscussion, sync, appState } = collaboration({ threads, entries });
  await openDiscussion();
  const { body } = dialogs[0];
  body.querySelector("textarea").value = "half a sentence";
  threads[0].messages.push({ id: "m2", author: "Bob", body: "Second", created_at: "2026-12-01T00:01:00Z" });
  appState.build.revision = 4;
  entries.unshift({ revision: 4, kind: "discussion" });
  sync();
  await vi.waitFor(() => expect(body.innerHTML).toContain("Second"));
  expect(body.querySelector("textarea").value).toBe("half a sentence");
});

it("the reply box is there at once, before the discussions are read again", async () => {
  const { openDiscussion } = collaboration();
  await openDiscussion();
  void openDiscussion();
  expect(dialogs[1].body.innerHTML).toContain("discussion-reply");
});

describe("Build collaboration empty states", () => {
  it("Activity with no edits says so", async () => {
    await collaboration().openActivity();
    expect(dialogs[0].body.innerHTML).toContain("No edits yet.");
  });

  it("a discussion with no messages says so", async () => {
    const threads = [{ id: "t1", position_key: START.split(" ").slice(0, 4).join(" "), fen: START, messages: [], resolved: false }];
    await collaboration({ threads }).openDiscussion();
    expect(dialogs[0].body.innerHTML).toContain("No messages yet.");
  });

  it("offers Delete on the messages the reader may delete", async () => {
    const message = { author: "Ann", body: "Hm.", created_at: "2026-12-01T00:00:00Z" };
    const threads = [{ id: "t1", position_key: START.split(" ").slice(0, 4).join(" "), fen: START, resolved: false,
      messages: [{ ...message, id: "mine", can_delete: true }, { ...message, id: "theirs", can_delete: false }] }];
    await collaboration({ threads }).openDiscussion();
    expect(dialogs[0].body.innerHTML).toContain('data-delete="mine"');
    expect(dialogs[0].body.innerHTML).not.toContain('data-delete="theirs"');
  });
});
