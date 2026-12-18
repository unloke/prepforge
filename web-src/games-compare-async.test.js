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
  const button = { disabled: false, textContent: "Check games", setAttribute() {}, removeAttribute() {} };
  const resultsHost = { innerHTML: "" };
  const deps = {
    ...asSlices(appState), countOf, MAX_FETCH, requireSignIn: () => true,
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
