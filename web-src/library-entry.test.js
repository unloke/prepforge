import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./core/api.js", () => ({ api: vi.fn(), currentOwnerId: vi.fn(), postJson: vi.fn(), setStatus: vi.fn(), setStatusError: vi.fn(), playerDayQuery: vi.fn() }));
vi.mock("./core/modals.js", () => ({ showInputModal: vi.fn() }));
vi.mock("./repertoire-limit.js", () => ({ repertoireLimitMessage: () => "" }));
import { postJson, setStatus } from "./core/api.js";
import { showInputModal } from "./core/modals.js";
import { createLibrary, defaultRepertoireNameFromPgn, promptImportRepertoireFromPgn } from "./library-entry.js";

describe("Library PGN import dialog", () => {
  let form, hydrateBuild, switchView;
  beforeEach(() => {
    vi.clearAllMocks();
    hydrateBuild = vi.fn();
    switchView = vi.fn();
    createLibrary({ hydrateBuild, switchView, ensureSession: async () => true });
    showInputModal.mockImplementation((options) => { form = options; return Promise.resolve(null); });
  });
  it("keeps empty submissions open without requesting or showing a toast", async () => {
    await promptImportRepertoireFromPgn();
    const close = vi.fn();
    await expect(form.onSubmit({ pgn: "  " }, close)).rejects.toThrow("Paste a PGN or choose a file");
    expect(close).not.toHaveBeenCalled();
    expect(postJson).not.toHaveBeenCalled();
    expect(setStatus).not.toHaveBeenCalled();
  });
  it("leaves server validation errors for the dialog's inline error handler", async () => {
    await promptImportRepertoireFromPgn();
    postJson.mockRejectedValueOnce(new Error("PGN must contain at least one legal move."));
    const close = vi.fn();
    await expect(form.onSubmit({ pgn: "junk" }, close)).rejects.toThrow("PGN must contain");
    expect(close).not.toHaveBeenCalled();
    expect(hydrateBuild).not.toHaveBeenCalled();
    expect(setStatus).not.toHaveBeenCalled();
  });
  it("opens on the side and name of a repertoire this app exported", async () => {
    const own = '[Event "PrepForge Repertoire"]\n[White "Opponent"]\n[Black "My Sicilian"]\n[PrepForgeColor "black"]\n\n1. e4 c5 *';
    await promptImportRepertoireFromPgn(own, { defaultName: "my-sicilian" });
    expect(form.fields.slice(0, 2).map((field) => field.default)).toEqual(["My Sicilian", "black"]);
    await promptImportRepertoireFromPgn('[Event "Najdorf"]\n[Black "Repertoire"]\n[PrepForgeColor "black"]\n\n1. e4 c5 *');
    expect(form.fields.slice(0, 2).map((field) => field.default)).toEqual(["Najdorf", "black"]);
  });
  it("takes a file's side from its moves, and leaves a game's side to the one who played it", async () => {
    const black = "1. e4 (1. d4 d5) 1... c6 *";
    await promptImportRepertoireFromPgn(black, { defaultName: "caro" });
    expect(form.fields[1].default).toBe("black");
    await promptImportRepertoireFromPgn(black, { defaultColor: "white", fromGame: true });
    expect(form.fields[1].default).toBe("white");
  });
  it("names a study from its file as it does from a paste, and any other file by its file name", async () => {
    await promptImportRepertoireFromPgn('[Event "Italian: Chapter 1"]\n[StudyName "Italian"]\n\n1. e4 *', { defaultName: "lichess_study_italian" });
    expect(form.fields.slice(0, 2).map((field) => field.default)).toEqual(["Italian", "white"]);
    await promptImportRepertoireFromPgn('[Event "Rated game"]\n\n1. e4 *', { defaultName: "my games" });
    expect(form.fields[0].default).toBe("my games");
  });
  it("refuses a PGN over the size limit without uploading it", async () => {
    await promptImportRepertoireFromPgn();
    await expect(form.onSubmit({ pgn: "x".repeat(1_000_001) }, vi.fn())).rejects.toThrow("over 1 MB");
    expect(postJson).not.toHaveBeenCalled();
  });
  it("imports valid PGN, opens it, closes on success and quotes the name in the toast", async () => {
    await promptImportRepertoireFromPgn();
    const payload = { repertoire_id: "imported", name: "Imported game", selected_node_id: "root" };
    postJson.mockResolvedValueOnce(payload);
    const close = vi.fn();
    await form.onSubmit({ pgn: "1. e4 *", color: "white", name: "Imported game" }, close);
    expect(postJson).toHaveBeenCalledWith("/api/repertoires/import-pgn", { pgn: "1. e4 *", color: "white", name: "Imported game" });
    expect(close).toHaveBeenCalledWith(payload);
    expect(switchView).toHaveBeenCalledWith("build");
    expect(setStatus).toHaveBeenCalledWith("Imported “Imported game”");
    postJson.mockResolvedValueOnce({ ...payload, left_out: ["Endgame"] });
    await form.onSubmit({ pgn: "1. e4 *", color: "white", name: "Imported game" }, close);
    expect(setStatus).toHaveBeenLastCalledWith("Imported “Imported game” · Left out 1: Endgame");
  });
});

describe("the name of an import", () => {
  it("is the study's, not its first chapter's", () => {
    const pgn = (...events) => events.map((event) => `[Event "${event}"]\n\n1. e4 *`).join("\n\n");
    expect(defaultRepertoireNameFromPgn(pgn("My French: Advance", "My French: Exchange"))).toBe("My French");
    expect(defaultRepertoireNameFromPgn(pgn("My French: Advance"))).toBe("My French: Advance");
    expect(defaultRepertoireNameFromPgn(pgn("Club night", "League"))).toBe("Club night");
  });
});
