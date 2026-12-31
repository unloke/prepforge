import { createGameRecorder } from "./lichess-games.js";
import { vi } from "vitest";
import { appSource } from "./test-app-source.js";
import { asSlices } from "./state/as-slices.fixture.js";

// The latest-game path is one import (Analyze's "Last game" and the watcher's
// "You just finished a game!" card) and one watch loop. These read the real
// functions out of the app source so a change to either cannot slip past.
const source = appSource();
function body(marker) {
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`not found: ${marker}`);
  return source.slice(start, source.indexOf("\n}\n", start) + 2);
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}


// ---- the watcher -----------------------------------------------------------
// A minimal window/document/timer world: the watch loop is promise-driven, so
// the tests drive focus and read what the probe decided.
function watchHarness({ latestSequence = [], accounts = [{ id: "a1", username: "me" }], owner = "u1" } = {}) {
  const listeners = new Map();
  const doc = {
    visibilityState: "visible",
    addEventListener: (type, fn) => listeners.set(`doc:${type}`, fn),
    removeEventListener: (type) => listeners.delete(`doc:${type}`),
  };
  const win = {
    setTimeout: () => 0,
    clearTimeout: () => {},
    addEventListener: (type, fn) => listeners.set(`win:${type}`, fn),
    removeEventListener: (type) => listeners.delete(`win:${type}`),
  };
  let probe = 0;
  const appState = {
    lichessUsername: "me",
    lichessAccounts: accounts,
    currentView: "analyze",
  };
  const shown = [];
  const seen = [];
  const notices = {
    show: (_message, opts) => {
      const card = { key: opts.key, title: opts.title, onClose: opts.onClose, removed: false };
      card.dismiss = vi.fn(() => {
        card.removed = true;
        const close = card.onClose;
        card.onClose = null;
        close?.();
      });
      shown.push({ card, opts });
      return card;
    },
  };
  const slots = {
    api: vi.fn(async () => {
      const next = latestSequence[Math.min(probe++, latestSequence.length - 1)] || { has_game: false };
      if (next instanceof Error) throw next;
      return next;
    }),
    owner: () => owner,
    // Lichess /api/users/status: one answer per read, `playing` or not.
    status: vi.fn(async () => ({ ok: true, status: 200, json: async () => [{ id: "me" }] })),
  };
  const deps = {
    ...asSlices(appState), notices,
    window: win, document: doc,
    api: (...args) => slots.api(...args),
    lichessGames: { forNotice: vi.fn(async game => game), abandon: vi.fn(), status: async (ids) => { // the shared reader: text, or a throw
      const resp = await slots.status(`https://lichess.org/api/users/status?ids=${ids}`, { cache: "no-store" });
      if (!resp.ok) throw Object.assign(new Error(`HTTP ${resp.status}`), resp.status === 429 ? { retryInMs: 60_000 } : {});
      return JSON.stringify(await resp.json());
    },
      recentSources: vi.fn(async names => ({
      sources: names.map(username => ({ username, pgn: "1. e4 *" })), sourceErrors: [],
    })) },
    latestLichessGame: (...args) => slots.api(...args),
    fetch: (...args) => slots.status(...args),
    postJson: vi.fn(async () => ({ ok: true })),
    currentOwnerId: () => slots.owner(),
    lichessAccounts: () => appState.lichessAccounts,
    switchView: vi.fn(),
    setStatus: vi.fn(),
    shell: { onLichessBaseline: vi.fn() },
  };
  deps.recordGameMisses = createGameRecorder(deps);
  const snippets = [
    "const LICHESS_RECENT_WINDOW_MS = 6 * 60 * 60 * 1000;",
    "const LICHESS_STATUS_POLL_MS = 10 * 1000;",
    "const LICHESS_STATUS_BACKOFF_MS = 60 * 1000;",
    "const LICHESS_FOCUS_MIN_GAP_MS = 2000;",
    "const LICHESS_NAV_MIN_GAP_MS = 10 * 1000;",
    "const LICHESS_JUST_FINISHED_MS = 20 * 60 * 1000;",
    "const CATCH_UP_GAMES = 10;",
    "let newGameNudgeCard = null;",
    "let analyzeEntry = null;",
    "let acknowledgedGameIds = new Set();",
    "let latestProbe = null;",
    "let newGameNudgeHold = null;",
    "let newGameNudgeVersion = 0;",
    "let watchWasAway = false, foregroundRefreshPending = false;",
    "let seenWrite = Promise.resolve();",
    "let lichessWasPlaying = false, statusGeneration = 0;",
    body("export function startLichessGameWatch(").replace("export ", ""),
    body("function stopLichessGameWatch("),
    body("function resetLichessGameWatch("),
    body("function watchIdentity("),
    body("function watchUsernames("),
    body("async function readLichessStatus("),
    body("export function noteLichessActivity(").replace("export ", ""),
    body("function scheduleLichessPoll("),
    body("export function finishedRecently(").replace("export ", ""),
    body("function checkLatestLichessGame("),
    body("async function probeLatestLichessGame("),
    body("function showNewGameWidget("),
    body("export function holdNewGameNudge(").replace("export ", ""),
    body("export function dismissNewGameNudge(").replace("export ", ""),
    body("export async function markLichessSeen(").replace("export ", ""),
  ].join("\n");
  const api2 = new Function(...Object.keys(deps), `${snippets}
    return { startLichessGameWatch, resetLichessGameWatch, noteLichessActivity, readLichessStatus, checkLatestLichessGame, markLichessSeen,
      dismissNewGameNudge, holdNewGameNudge, finishedRecently };`)(...Object.values(deps));
  return { ...api2, ...asSlices(appState), appState, shown, deps, slots, listeners, seen, get probeCount() { return probe; } };
}

// "base" is the game already there when the watch starts: reviewed, so it is
// the silent baseline. A fresh unreviewed first sighting is offered (see below).
const gamePayload = (id, { white = "me", black = "them", minutesAgo = 1, isNew = id !== "base" } = {}) => ({
  has_game: true, heads: { [white]: id }, lichess_id: id, white, black, result: "1-0", is_new: isNew,
  source_account: white, finished_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
});

const seenWrites = (h) => h.deps.postJson.mock.calls.filter(([path]) => path === "/api/lichess/seen");
const compares = (h) => h.deps.postJson.mock.calls.filter(([path]) => path === "/api/lichess/compare").map(([, body]) => body.count);

export { watchHarness, deferred, gamePayload, seenWrites, compares };
