import { expect, it, vi } from "vitest";
import { appSource } from "./test-app-source.js";

// A reload, another tab or a new sign-in used to show "No games checked yet"
// until Check ran again (a Lichess fetch, 6 a minute, that queues misses again).
// The last Check's ledger now comes back for the same account and sources.
const source = appSource();
const start = source.indexOf("const checkCacheKey = ");
const end = source.indexOf("\nfunction gamesSourceSelection(", start);

function harness({ owner = "u1", selection = { linkedMode: "all", accountIds: [], external: [] } } = {}) {
  const values = new Map();
  const localStorage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
  const appState = { signedIn: true, accountUserId: owner };
  const replayState = { replayResults: null, replayCheckBusy: false };
  const renderReplayResults = vi.fn(async () => {});
  const deps = { localStorage, appState, replayState, renderReplayResults, gamesSourceSelection: () => selection };
  const api = new Function(...Object.keys(deps), `${source.slice(start, end)}\nreturn { cacheGamesCheck, restoreGamesCheck };`)(...Object.values(deps));
  return { ...api, appState, replayState, renderReplayResults, values };
}

it("brings back the last ledger for the same account and sources", () => {
  const h = harness();
  const payload = { games: [{ id: 1 }], count: 1 };
  h.cacheGamesCheck("u1", JSON.stringify({ linkedMode: "all", accountIds: [], external: [] }), payload);
  h.restoreGamesCheck();
  expect(h.replayState.replayResults).toEqual(payload);
  expect(h.renderReplayResults).toHaveBeenCalledOnce();
});

it("keeps it to its account, its sources, and out of a running Check", () => {
  const h = harness();
  h.cacheGamesCheck("u1", JSON.stringify({ linkedMode: "none", accountIds: [], external: ["other"] }), { games: [] });
  h.restoreGamesCheck();
  expect(h.replayState.replayResults).toBe(null);

  h.cacheGamesCheck("u1", JSON.stringify({ linkedMode: "all", accountIds: [], external: [] }), { games: [] });
  h.replayState.replayCheckBusy = true;
  h.restoreGamesCheck();
  expect(h.replayState.replayResults).toBe(null);

  h.replayState.replayCheckBusy = false;
  h.appState.accountUserId = "u2";
  h.restoreGamesCheck();
  expect(h.replayState.replayResults).toBe(null);
  expect(h.renderReplayResults).not.toHaveBeenCalled();
});
