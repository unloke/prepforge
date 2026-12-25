import { gamesKey } from "./account-keys.js";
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
  const deps = { gamesKey, localStorage, appState, replayState, renderReplayResults, gamesSourceSelection: () => selection };
  const api = new Function(...Object.keys(deps), `${source.slice(start, end)}\nreturn { cacheGamesCheck, restoreGamesCheck };`)(...Object.values(deps));
  return { ...api, appState, replayState, renderReplayResults, values };
}

it("keeps PGN only for its owner, selection and resolved accounts", () => {
  const h = harness();
  const selection = { linkedMode: "all", accountIds: [], external: [] };
  const snapshot = { ids: ["g"], usernames: ["me"], sources: [{ username: "me", pgn: "1. e4 *" }] };
  h.cacheGamesCheck("u1", JSON.stringify(selection), snapshot);
  expect(h.restoreGamesCheck(selection, ["me"])).toEqual(snapshot);
  expect(h.restoreGamesCheck(selection, ["another"])).toBeNull();
  expect(h.restoreGamesCheck({ ...selection, linkedMode: "none" }, ["me"])).toBeNull();
  h.cacheGamesCheck("u1", JSON.stringify(selection), { usernames: ["me"] });
  expect(h.restoreGamesCheck(selection, ["me"])).toBeNull();
  h.cacheGamesCheck("u1", JSON.stringify(selection), snapshot);
  h.appState.accountUserId = "u2";
  expect(h.restoreGamesCheck(selection, ["me"])).toBeNull();
  expect(h.renderReplayResults).not.toHaveBeenCalled();
});
