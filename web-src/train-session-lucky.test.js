import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { sliceArgs } from "./state/as-slices.fixture.js";

import {
  beginLuckyDiscovery,
  cancelLuckyDiscovery,
  finishLuckyDiscovery,
  luckyDiscoveryCurrent,
} from "./train-lucky-control.js";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function luckyEntry(appState, ensureSession) {
  const source = readFileSync(new URL("./controllers/train-session.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const start = source.indexOf("async function onFeelingLucky");
  const end = source.indexOf("\nexport async function takebackPlaySession", start);
  const body = source.slice(start, end);
  return new Function(
    "appState", "analysisState", "buildState", "trainState", "replayState", "teamsState", "settingsState",
    "ensureSession", "syncTrainSessionControls",
    "beginLuckyDiscovery",
    "finishLuckyDiscovery",
    "luckyDiscoveryCurrent",
    `${body}; return { onFeelingLucky };`,
  )(...sliceArgs(appState), ensureSession, () => {}, beginLuckyDiscovery, finishLuckyDiscovery, luckyDiscoveryCurrent);
}

describe("Random discovery auth ownership", () => {
  it("takes ownership before the session await, so navigation cancels a late start", async () => {
    const appState = { playStartToken: 0 };
    const auth = deferred();
    const { onFeelingLucky } = luckyEntry(appState, () => auth.promise);

    const pending = onFeelingLucky();
    expect(appState.luckyRun).not.toBeNull();
    expect(appState.luckyBusy).toBe(true);

    cancelLuckyDiscovery(appState);
    auth.resolve(true);
    await pending;

    expect(appState.luckyBusy).toBe(false);
  });
});
