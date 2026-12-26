import { saveSessionMemo } from "./train-session-memo.js";
import { saveRehearsal } from "./train-rehearsal.js";
import "fake-indexeddb/auto";
import { afterEach, expect, it, vi } from "vitest";
import { eraseAccountData } from "./account-cleanup.js";
import { endDeletedSession } from "./core/account-deletion.js";
import { storeSession, storedSession } from "./controllers/session-store.js";
import { saveCheckpoint, loadCheckpoint } from "./analyze-checkpoint.js";
import { saveScoutRun, listScoutRuns, loadScoutRun } from "./scout-history.js";
import { saveDurableOutbox, loadDurableOutbox } from "./outbox-db.js";
import * as keys from "./account-keys.js";

function storage() {
  const data = new Map();
  return { get length() { return data.size; }, key: i => [...data.keys()][i],
    getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
}
afterEach(() => vi.unstubAllGlobals());

it("removes only the deleted owner's data, including indexes, drafts and pending writes", async () => {
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("sessionStorage", storage());
  const merge = (prior, incoming) => incoming ?? prior;
  const owners = ["abc", "abcd"];
  const local = id => [keys.historyKey(id), keys.memoPrefix(id) + "1", keys.rehearsalPrefix(id) + "1",
    keys.previewPrefix(id) + "mixed", keys.shapePrefix(id) + "library", keys.playKey(id), keys.gamesKey(id), keys.caughtUpPrefix(id) + "me",
    keys.tasksKey(id)];
  storeSession({ id: owners[1] });
  for (const id of owners) {
    for (const k of local(id)) localStorage.setItem(k, "private");
    sessionStorage.setItem(keys.returnPrefix(id) + "build", "move");
    sessionStorage.setItem(keys.teamKey(id), "name");
    expect(await saveCheckpoint({ ownerId: id, gameId: "g", requestId: "a" })).toBe(true);
    expect(await saveScoutRun(id, { key: "me" })).toBe(true);
    await saveDurableOutbox(id, { draft: true }, null, merge);
  }
  endDeletedSession({ accountUserId: "abc" }, "abc");
  expect(await eraseAccountData("abc")).toBe(true);
  await saveDurableOutbox("abc", { draft: true }, null, merge);
  expect(await saveCheckpoint({ ownerId: "abc", gameId: "g", requestId: "late" })).toBe(false);
  expect(await saveScoutRun("abc", { key: "me" })).toBe(false);
  expect(saveSessionMemo("abc", "1", {})).toBe(false);
  saveRehearsal("abc", "1", 1, 2);
  expect(storedSession()?.id).toBe("abcd");
  for (const id of owners) {
    const retained = id === "abcd";
    for (const k of local(id)) expect(!!localStorage.getItem(k), k).toBe(retained);
    expect(!!sessionStorage.getItem(keys.returnPrefix(id) + "build")).toBe(retained);
    expect(!!sessionStorage.getItem(keys.teamKey(id))).toBe(retained);
    expect(!!await loadCheckpoint("g", id)).toBe(retained);
    expect(!!await loadCheckpoint(null, id)).toBe(retained);
    expect(!!await loadScoutRun(id, "me")).toBe(retained);
    expect(await listScoutRuns(id)).toHaveLength(Number(retained));
    expect(!!await loadDurableOutbox(id, merge)).toBe(retained);
  }
});

it("reports partial deletion while still clearing other stores", async () => {
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("sessionStorage", { get length() { throw new Error("blocked"); } });
  storeSession({ id: "partial" });
  expect(await saveScoutRun("partial", { key: "me" })).toBe(true);
  expect(await eraseAccountData("partial")).toBe(false);
  expect(storedSession()).toBeNull();
  expect(await listScoutRuns("partial")).toEqual([]);
});
