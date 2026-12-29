import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import * as db from "./outbox-db.js";
import { composeOutboxMerge } from "./outbox-state.js";
import { buildOutbox } from "./build-outbox.js";
import { flushGroups, groupAttempts, trainOutbox, ungroupAttempts } from "./train-outbox.js";

// The store is feature-blind: the merge it applies is the caller's.
const merge = composeOutboxMerge([buildOutbox, trainOutbox]);
const loadDurableOutbox = (owner) => db.loadDurableOutbox(owner, merge);
const saveDurableOutbox = (owner, state, settled = null) => db.saveDurableOutbox(owner, state, settled, merge);
const clearDurableOutbox = (owner) => db.clearDurableOutbox(owner, merge);

beforeEach(() => { vi.stubGlobal("indexedDB", new IDBFactory()); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const sample = () => ({ build: { pending: [{ tempId: "tmp-a", repertoireId: "r", uci: "e2e4" }],
  pendingDeletes: [{ id: "n", repertoireId: "r" }], idMap: { "tmp-old": "real-old" },
  rejected: [{ tempId: "bad", error: "invalid" }] },
  train: { pending: [{ attempt_uuid: "attempt", session_id: "s", node_id: "n" }] },
});

it("keeps each owner's work separate", async () => {
  await saveDurableOutbox("a", sample(), { build: { adds: ["older"] } });
  const stored = await loadDurableOutbox("a");
  expect(stored.build.pending).toEqual(sample().build.pending);
  expect(stored.build.settled.adds).toContain("older");
  expect((await loadDurableOutbox("b")).build.pending).toEqual([]);
});

it("an aborted write leaves no partial commit", async () => {
  await saveDurableOutbox("a", sample());
  const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
    throw new DOMException("quota", "QuotaExceededError");
  });
  await expect(saveDurableOutbox("a", { train: { pending: [{ attempt_uuid: "new" }] } }))
    .rejects.toMatchObject({ name: "QuotaExceededError" });
  put.mockRestore();
  expect((await loadDurableOutbox("a")).train.pending.map((op) => op.attempt_uuid)).toEqual(["attempt"]);
});

it("concurrent transactions merge independent tabs instead of overwriting each other", async () => {
  await Promise.all(Array.from({ length: 30 }, (_, i) => saveDurableOutbox("a", {
    train: { pending: [{ attempt_uuid: `u-${i}` }] },
  })));
  expect((await loadDurableOutbox("a")).train.pending).toHaveLength(30);
});

it("a stale writer cannot replay settled adds/deletes/attempts", async () => {
  const stale = sample();
  await saveDurableOutbox("a", stale);
  await saveDurableOutbox("a", {}, { build: { adds: ["tmp-a"], deletes: ["n"] }, train: ["attempt"] });
  await clearDurableOutbox("a");
  await saveDurableOutbox("a", stale);
  const restored = await loadDurableOutbox("a");
  expect(restored.build.pending).toEqual([]);
  expect(restored.build.pendingDeletes).toEqual([]);
  expect(restored.train.pending).toEqual([]);
  expect(restored.build.idMap).toEqual(stale.build.idMap);
});

it("clear never erases another tab's work", async () => {
  await saveDurableOutbox("a", { train: { pending: [{ attempt_uuid: "other" }] } });
  await clearDurableOutbox("a");
  expect((await loadDurableOutbox("a")).train.pending).toHaveLength(1);
});

it("settlements outlive many later edits in a suspended tab", async () => {
  await saveDurableOutbox("a", {}, { build: { adds: ["old"] } });
  for (let i = 0; i < 250; i++) await saveDurableOutbox("a", {}, { build: { adds: [`new-${i}`] } });
  await saveDurableOutbox("a", { build: { pending: [{ tempId: "old", uci: "e2e4" }] } });
  expect((await loadDurableOutbox("a")).build.pending).toEqual([]);
});

it("refused training attempts settle and never return to pending", async () => {
  const attempts = [{ session_id: "s", node_id: "n", correct: true, attempt_uuid: "u" }];
  await saveDurableOutbox("a", { train: { pending: attempts } });
  const outcome = await flushGroups(groupAttempts(attempts), async () => {
    throw Object.assign(new Error("gone"), { status: 404 });
  });
  expect(outcome.rejectedGroups).toHaveLength(1);
  await saveDurableOutbox("a", { train: { pending: ungroupAttempts(outcome.failedGroups) } }, { train: ["u"] });
  await saveDurableOutbox("a", { train: { pending: attempts } });
  const stored = await loadDurableOutbox("a");
  expect(stored.train.pending).toEqual([]);
  expect(stored.train.rejected).toBeUndefined();
});

it("queued writes snapshot mutable queues before awaiting database initialization", async () => {
  const state = sample();
  const saving = saveDurableOutbox("a", state);
  state.build.pending.length = 0;
  await saving;
  expect((await loadDurableOutbox("a")).build.pending).toHaveLength(1);
});

it("recovery reads work even when storage refuses new writes", async () => {
  await saveDurableOutbox("a", sample(), { build: { adds: ["settled"] } });
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
    throw new DOMException("quota", "QuotaExceededError");
  });
  const restored = await loadDurableOutbox("a");
  expect(restored.build.pending).toEqual(sample().build.pending);
  expect(restored.build.settled.adds).toEqual(["settled"]);
  expect((await loadDurableOutbox("new-owner")).build.pending).toEqual([]);
  await clearDurableOutbox("a");
});

it("an attempt keeps the time it was answered through grouping and a failed flush", () => {
  const attempt = { session_id: "s", node_id: "n", correct: true, attempt_uuid: "u", answered_at: "2026-12-01T10:00:00.000Z", utc_offset: 480 };
  const groups = groupAttempts([attempt], "s", null);
  expect(groups[0][1][0]).toMatchObject({ answered_at: attempt.answered_at, utc_offset: 480 });
  expect(ungroupAttempts(groups)[0]).toEqual(attempt);
});

it("a guest's unsent work moves to the account they sign in to, settled work stays settled", async () => {
  await saveDurableOutbox("guest", sample());
  await saveDurableOutbox("guest", { train: { pending: [{ attempt_uuid: "sent" }] } }, { train: ["attempt"] });
  await saveDurableOutbox("ann", { train: { pending: [{ attempt_uuid: "hers" }] } });
  await db.moveOwnerOutbox("guest", "ann", merge);
  const ann = await loadDurableOutbox("ann");
  expect(ann.build.pending.map((op) => op.tempId)).toEqual(["tmp-a"]);
  expect(ann.train.pending.map((op) => op.attempt_uuid)).toEqual(["hers", "sent"]);
  await saveDurableOutbox("ann", sample());
  expect((await loadDurableOutbox("ann")).train.pending).toHaveLength(2);
  expect((await loadDurableOutbox("guest")).build.pending).toEqual([]);
  await db.moveOwnerOutbox("nobody", "ann", merge);
  expect((await loadDurableOutbox("ann")).train.pending).toHaveLength(2);
});
