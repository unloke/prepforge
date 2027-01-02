import { expect, it, vi } from "vitest";
import { MAX_FETCH } from "./generated/shared-constants.js";
import { countOf } from "./plural.js";
import { appSource } from "./test-app-source.js";
import { asSlices } from "./state/as-slices.fixture.js";

const source = appSource();
const tick = () => new Promise((resolve) => setTimeout(resolve));

function harness() {
  const appState = { signedIn: true, accountUserId: "owner" };
  let selection = { linkedMode: "none", external: ["first"], accountIds: [] };
  const requests = [];
  const button = { disabled: false, textContent: "Check games", setAttribute: vi.fn(), removeAttribute() {} };
  const resultsHost = { innerHTML: "" };
  const deps = {
    ...asSlices(appState), countOf, MAX_FETCH, ensureSession: async () => true,
    gamesSourceSelection: () => selection, lichessAccounts: () => [],
    resolveFetchUsernames: ({ selection }) => selection.external,
    lichessGames: { recentSources: vi.fn(async (names) => ({ sources: names.map(username => ({ username, pgn: `pgn of ${username}` })), sourceErrors: [] })) },
    document: {
      getElementById: (id) => id === "replay-count" ? { value: 10 } : id === "replay-results" ? resultsHost : button,
    },
    postJson: vi.fn(() => new Promise((resolve) => requests.push(resolve))),
    renderReplayResults: vi.fn(), renderLedgerSkeleton: vi.fn(),
    resetGamesResults: vi.fn(), renderReplayFailure: vi.fn(),
    setStatus: vi.fn(), setStatusError: vi.fn(), cacheGamesCheck: vi.fn(),
    restoreGamesCheck: vi.fn(() => null), refreshGamesIfBehind: vi.fn(),
  };
  const start = source.indexOf("async function runLichessCompare(");
  const end = source.indexOf("\n}\n", start) + 2;
  const run = new Function(...Object.keys(deps), `return (${source.slice(start, end)});`)(...Object.values(deps));
  return { ...asSlices(appState), appState, requests, button, deps, resultsHost, run, change: () => { selection = { ...selection, external: ["second"] }; } };
}

it("shows the ledger skeleton while the check is in flight", async () => {
  const h = harness();
  const pending = h.run();
  await tick();
  await Promise.resolve();
  expect(h.deps.renderLedgerSkeleton).toHaveBeenCalledTimes(1);
  // The rows the fetch will replace, not the pre-check idle card.
  expect(h.deps.renderLedgerSkeleton.mock.calls[0][0]).toBe(h.resultsHost);
  h.requests[0]({ games: [], count: 0 });
  await pending;
});

it("drops an automatic Games response when its sources change", async () => {
  const h = harness();
  const pending = h.run();
  await tick();
  h.change();
  h.requests[0]({ games: [], count: 0 });
  await pending;
  expect(h.replayState.replayResults).toBeUndefined();
  expect(h.deps.renderReplayResults).not.toHaveBeenCalled();
  expect(h.button.disabled).toBe(false);
  // Its skeleton is still up: the new sources are read in its place.
  expect(h.deps.refreshGamesIfBehind).toHaveBeenCalledOnce();
});

it("keeps the last list under the reason when Lichess cannot be read, and goes on by itself", async () => {
  vi.useFakeTimers();
  try {
    const h = harness();
    h.appState.currentView = "replay";
    const kept = { count: 7, sources: [{ username: "first", pgn: "old" }], usernames: ["first"], ids: ["g1"], checked_at: "then" };
    h.deps.restoreGamesCheck.mockReturnValue(kept);
    h.deps.lichessGames.recentSources.mockRejectedValueOnce(Object.assign(new Error("Lichess is busy"), { retryInMs: 60_000 }));
    await h.run();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.deps.renderReplayFailure).not.toHaveBeenCalled();
    h.requests[0]({ games: [{ lichess_id: "g1" }], count: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.replayState.replayResults.games).toHaveLength(1);
    expect(h.deps.setStatusError).toHaveBeenCalledWith("Lichess is busy");
    await vi.advanceTimersByTimeAsync(61_000);
    expect(h.deps.lichessGames.recentSources).toHaveBeenLastCalledWith(["first"], 10);
  } finally { vi.useRealTimers(); }
});

it("lets the latest Check own results and its busy state", async () => {
  const h = harness();
  const first = h.run();
  const second = h.run();
  await tick();
  // The superseded Check stops after its Lichess read: it never posts.
  await first;
  expect(h.requests).toHaveLength(1);
  expect(h.button.disabled).toBe(true);
  expect(h.replayState.replayCheckBusy).toBe(true);
  expect(h.button.setAttribute).toHaveBeenCalledWith("aria-label", "Checking…");
  expect(h.button.textContent).toBe("Check games");
  expect(h.deps.renderReplayResults).not.toHaveBeenCalled();
  h.requests[0]({ games: [], count: 2 });
  await second;
  expect(h.replayState.replayResults.count).toBe(2);
  expect(h.button.disabled).toBe(false);
});

it("uses the singular when a compare returns one game", async () => {
  const h = harness();
  const pending = h.run();
  await tick();
  h.requests[0]({ games: [], count: 1, misses_recorded: 1, username: "self" });
  await pending;
  expect(h.deps.setStatus).toHaveBeenCalledWith("Fetched 1 game · 1 forgotten move added to training");
});

it("raises no notice over the results when nothing was added to training", async () => {
  const h = harness();
  const pending = h.run();
  await tick();
  h.requests[0]({ games: [], count: 10, misses_recorded: 0, username: "first" });
  await pending;
  // The ledger header already names the count and source; a toast on top of
  // the results covered the expanded board on phones.
  expect(h.deps.setStatus).toHaveBeenLastCalledWith("");
  expect(h.deps.setStatus.mock.calls.flat().join(" ")).not.toContain("Fetched 10 games");
});

it("reads each source from Lichess in the browser and posts the PGN it got", async () => {
  const h = harness();
  const pending = h.run();
  await tick();
  expect(h.deps.lichessGames.recentSources).toHaveBeenCalledWith(["first"], 10);
  expect(h.deps.postJson).toHaveBeenCalledWith("/api/lichess/compare",
    { count: 10, sources: [{ username: "first", pgn: "pgn of first" }] });
  h.requests[0]({ games: [], count: 0 });
  await pending;
  expect(h.replayState.replayResults.source_errors).toEqual([]);
});

it("fails the check without posting when Lichess answers for no source", async () => {
  const h = harness();
  h.deps.lichessGames.recentSources.mockRejectedValue(new Error("Could not reach Lichess"));
  await h.run();
  expect(h.deps.postJson).not.toHaveBeenCalled();
  expect(h.deps.renderReplayFailure).toHaveBeenCalledWith("Could not reach Lichess");
  expect(h.button.disabled).toBe(false);
});

// refreshGamesIfBehind, run from source with a clock the test owns.
function autoHarness({ games, selection, snapshot, newest = null, view = "replay", section = "games", names = ["me"] } = {}) {
  const appState = { signedIn: true, accountUserId: "owner", currentView: view, lichessBaselineId: newest };
  const replayState = { replayCheckBusy: false, replaySection: section, replayResults: games ? { games } : null };
  const timers = [], sample = { value: "10" };
  const deps = {
    appState, replayState, runLichessCompare: vi.fn(), document: { getElementById: () => sample },
    restoreGamesCheck: () => snapshot || games && { ids: games.map(g => g.lichess_id) },
    gamesSourceSelection: () => selection || ({ linkedMode: "all", external: [], accountIds: [] }),
    lichessAccounts: () => [], resolveFetchUsernames: () => names,
    setTimeout: (fn) => { timers.push(fn); return timers.length; }, clearTimeout: (id) => { timers[id - 1] = null; },
  };
  const start = source.indexOf("let gamesAutoChecked = null;");
  const end = source.indexOf("\n}\n", source.indexOf("function refreshGamesIfBehind(", start)) + 2;
  const refresh = new Function(...Object.keys(deps), `${source.slice(start, end)}; return refreshGamesIfBehind;`)(...Object.values(deps));
  const flush = () => timers.splice(0).forEach((fn) => fn?.());
  const run = () => { refresh(); flush(); };
  return { appState, replayState, deps, run, refresh, flush, sample };
}

it("never replaces a timeline selection with a refresh queued before a manual check", () => {
  const h = autoHarness({ games: [{ lichess_id: "old" }] });
  h.refresh();
  h.replayState.replayCheckToken = 1;
  h.flush();
  expect(h.deps.runLichessCompare).not.toHaveBeenCalled();
});

it("checks by itself when Games opens with no ledger, once", () => {
  const h = autoHarness();
  h.run();
  h.run();
  expect(h.deps.runLichessCompare).toHaveBeenCalledTimes(1);
});

it("checks again only when the watch has seen a game the ledger lacks", () => {
  const h = autoHarness({ games: [{ lichess_id: "old" }], newest: "old" });
  h.run();
  expect(h.deps.runLichessCompare).toHaveBeenCalledWith({ snapshot: { ids: ["old"] } });
  h.deps.runLichessCompare.mockClear();
  h.appState.lichessBaselineId = "new";
  h.run();
  expect(h.deps.runLichessCompare).toHaveBeenCalledWith();
  // A subset may exclude the watched game. Recheck its PGN without fetching it again.
  h.run();
  expect(h.deps.runLichessCompare).toHaveBeenLastCalledWith({ snapshot: { ids: ["old"] } });
});

it("shows the sample the ledger was read with, and keeps it for a newer game", () => {
  const h = autoHarness({ snapshot: { ids: ["old"], count: 30 }, newest: "new" });
  h.run();
  expect(h.sample.value).toBe("30");
  expect(h.deps.runLichessCompare).toHaveBeenCalledWith();
});

it("leaves the ledger alone away from Games, mid-check or with no source", () => {
  for (const options of [{ view: "build" }, { section: "scout" }, { names: [] }]) {
    const h = autoHarness(options);
    h.run();
    expect(h.deps.runLichessCompare).not.toHaveBeenCalled();
  }
  const busy = autoHarness();
  busy.replayState.replayCheckBusy = true;
  busy.run();
  expect(busy.deps.runLichessCompare).not.toHaveBeenCalled();
});

it("rechecks cached PGN against today's trees without fetching or grading again", async () => {
  const h = harness();
  const sources = [{ username: "first", pgn: "1. e4 *" }];
  const pending = h.run({ snapshot: { sources, count: 7, checked_at: "then", sourceErrors: [] } });
  await tick();
  expect(h.deps.lichessGames.recentSources).not.toHaveBeenCalled();
  expect(h.deps.postJson).toHaveBeenCalledWith("/api/lichess/compare", { sources, count: 7, purpose: "refresh" });
  h.requests[0]({ games: [{ departure_reason: "game_stayed_in_preparation" }], count: 1 });
  await pending;
  expect(h.replayState.replayResults.checked_at).toBe("then");
  expect(h.replayState.replayResults.games[0].departure_reason).toBe("game_stayed_in_preparation");
});

it("revalidates external, mixed and previously partial snapshots", () => {
  for (const linkedMode of ["none", "all"]) {
    const snapshot = { ids: ["old"] };
    const h = autoHarness({ snapshot, selection: { linkedMode, external: ["x"] } });
    h.run();
    expect(h.deps.runLichessCompare).toHaveBeenCalledWith({ revalidate: snapshot });
  }
  const snapshot = { ids: ["old"], sourceErrors: [{ username: "me" }] };
  const h = autoHarness({ snapshot });
  h.run();
  expect(h.deps.runLichessCompare).toHaveBeenCalledWith({ revalidate: snapshot });
});

it("keeps revalidation read-only when only the external source changed", async () => {
  const h = harness();
  const pending = h.run({ revalidate: { sources: [{ username: "first", pgn: "old" }], count: 7 } });
  await tick();
  expect(h.deps.lichessGames.recentSources).toHaveBeenCalledWith(["first"], 7);
  expect(h.deps.postJson).toHaveBeenCalledWith("/api/lichess/compare", expect.objectContaining({ purpose: "refresh" }));
  h.requests[0]({ games: [] });
  await pending;
});
