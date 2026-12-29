import { afterEach, expect, it, vi } from "vitest";
import { appState } from "./core/state.js";
import { hooks } from "./core/hooks.js";
import { createGamesController } from "./views/games-controller.js";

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
