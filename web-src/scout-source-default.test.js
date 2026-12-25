import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ owner: "u1" }));
vi.mock("./core/api.js", () => ({ currentOwnerId: () => h.owner }));
import { hooks } from "./core/hooks.js";

const { applyStoredSources, readSourceStore, writeSourceStore } = await import("./views/shared/source-store.js");
const SCOUT_DEFAULT = { linkedMode: "none", accountIds: [], external: [] };

const saveSettings = vi.fn(async () => {});
hooks.saveSettings = saveSettings;

describe("Games/Scout sources", () => {
  beforeEach(() => { h.owner = "u1"; saveSettings.mockClear(); applyStoredSources(null); });

  it("keeps Self for Games but starts Scout empty when nothing is stored", () => {
    // Games defaults to Self (checking your own games is the point there).
    expect(readSourceStore("games")).toEqual({ linkedMode: "all", accountIds: [], external: [] });
    // Scout defaults to no source, so Start can never silently scout the user.
    expect(readSourceStore("scout", SCOUT_DEFAULT)).toEqual(SCOUT_DEFAULT);
  });

  it("reads the account's stored selection and saves a pick to the account", async () => {
    applyStoredSources({ scout_source: { linkedMode: "none", external: ["DrNykterstein"] }, games_source: null });
    expect(readSourceStore("scout", SCOUT_DEFAULT)).toEqual({ linkedMode: "none", accountIds: [], external: ["DrNykterstein"] });
    writeSourceStore("games", { linkedMode: "none", external: ["rival"] });
    expect(readSourceStore("games").external).toEqual(["rival"]);
    await vi.waitFor(() => expect(saveSettings).toHaveBeenCalledWith({ games_source: { linkedMode: "none", accountIds: [], external: ["rival"] } }));
  });

  it("never shows one account's sources to the next account in this browser", () => {
    applyStoredSources({ scout_source: { linkedMode: "none", accountIds: [], external: ["secret"] } });
    h.owner = "u2";
    expect(readSourceStore("scout", SCOUT_DEFAULT)).toEqual(SCOUT_DEFAULT);
  });

});
