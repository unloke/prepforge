import { beforeEach, expect, it, vi } from "vitest";
import { clearRehearsal, loadRehearsal, saveRehearsal } from "./train-rehearsal.js";

beforeEach(() => {
  const data = new Map();
  vi.stubGlobal("localStorage", { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) });
});

it("remembers how far an unfinished run has come, per account and repertoire", () => {
  saveRehearsal("u1", "r1", 3, 10);
  expect(loadRehearsal("u1", "r1")).toEqual({ done: 3, total: 10 });
  expect(loadRehearsal("u2", "r1")).toBeNull();
  expect(loadRehearsal("u1", "r2")).toBeNull();
});

it("forgets a run once it is finished or cleared", () => {
  saveRehearsal("u1", "r1", 3, 10);
  saveRehearsal("u1", "r1", 10, 10);
  expect(loadRehearsal("u1", "r1")).toBeNull();
  saveRehearsal("u1", "r1", 3, 10);
  clearRehearsal("u1", "r1");
  expect(loadRehearsal("u1", "r1")).toBeNull();
});
