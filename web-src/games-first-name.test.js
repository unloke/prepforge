import { afterEach, expect, it, vi } from "vitest";
import { appState } from "./core/state.js";
import { hooks } from "./core/hooks.js";
import { createGamesController } from "./views/games-controller.js";
import { writeSourceStore } from "./views/shared/source-store.js";

afterEach(() => { vi.unstubAllGlobals(); hooks.saveSettings = null; });

// A visitor's first name used to be written before the guest it belongs to
// existed: the new account's empty settings then replaced it.
it("keeps the first name a visitor types: the guest session comes before the write", async () => {
  Object.assign(appState, { signedIn: false, accountUserId: null });
  const listeners = {};
  const host = { dataset: {}, addEventListener: (type, fn) => { listeners[type] = fn; } };
  vi.stubGlobal("document", {
    getElementById: () => null,
    querySelector: (selector) => (selector === ".games-panel" ? { querySelector: () => host } : null),
  });
  vi.stubGlobal("fetch", async () => ({ ok: true, status: 200, json: async () => ({ username: "Zed" }) }));
  const saves = [];
  hooks.saveSettings = (patch) => saves.push({ owner: appState.accountUserId, names: patch.games_source.external });
  const games = createGamesController({
    lichessAccounts: () => [],
    ensureSession: async () => {
      Object.assign(appState, { signedIn: true, accountUserId: "guest" });
      return true;
    },
  });
  games.bindGamesSource();
  const button = { disabled: false }, error = { hidden: true };
  const form = {
    elements: { username: { value: "zed" } },
    querySelector: (selector) => (selector === "button" ? button : error),
  };
  await listeners.submit({ preventDefault() {}, target: form }).catch(() => {});
  expect(saves).toEqual([{ owner: "guest", names: ["Zed"] }]);
  expect(games.gamesSourceSelection().external).toEqual(["Zed"]);
});

// Nothing linked: the one name typed into "Where do you go off book?" is yours.
// With several, or with a linked account, a typed name is somebody else.
it.each([
  [["Zed"], [], "You left prep"],
  [["Zed", "Rival"], [], "Player left prep"],
  [["Zed"], [{ id: "a", username: "Me" }], "Player left prep"],
])("typed %j with %j linked reads as %s", async (external, linked, badge) => {
  Object.assign(appState, { signedIn: true, accountUserId: "u1", lichessAccounts: linked });
  const el = () => ({ innerHTML: "", hidden: false, dataset: {}, querySelector: () => null, querySelectorAll: () => [], closest: () => null });
  const elements = { "replay-results": el(), "replay-summary": el() };
  vi.stubGlobal("document", { getElementById: (id) => elements[id] || null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {} });
  vi.stubGlobal("addEventListener", () => {});
  writeSourceStore("games", { linkedMode: "all", external });
  const games = createGamesController({ lichessAccounts: () => linked, ensureSession: async () => true });
  await games.renderReplayResults({ count: 1, games: [{
    lichess_id: "g1", white: "Zed", black: "x", result: "0-1", user_color: "white", source_account: "Zed",
    departure_reason: "user_left_preparation", departure_ply: 3, departure_move_uci: "f1c4", expected_move_uci: "f1b5", expected_move_san: "Bb5",
    move_san_history: ["e4", "e5", "Bc4"], repertoire_id: "r", repertoire_name: "White main",
  }] });
  expect(String(elements["replay-results"].innerHTML)).toContain(badge);
});
