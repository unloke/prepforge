import { afterEach, expect, it, vi } from "vitest";

// The boards of a team stand under its members. The directory knows how many
// members there are before the team itself answers.
vi.mock("../core/api.js", () => ({
  api: () => new Promise(() => {}), currentOwnerId: () => "u1", postJson: vi.fn(), setStatus: vi.fn(), setStatusError: vi.fn(),
}));
vi.mock("../core/state.js", () => ({
  appState: { accountUserId: "u1", ownerGeneration: 0 },
  teamsState: { teams: [{ id: "t1", name: "Club", role: "member", member_count: 3 }], selectedTeamId: null },
}));
vi.mock("../core/modals.js", () => ({ showConfirmModal: vi.fn(), showInputModal: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

it("holds a place for every member while the team loads", async () => {
  const els = new Map();
  const el = (id) => els.get(id) || els.set(id, { dataset: {}, innerHTML: "" }).get(id);
  const shown = ["team-detail-card", "team-detail-name", "team-members", "team-shared-repertoires"];
  vi.stubGlobal("document", { getElementById: (id) => (shown.includes(id) ? el(id) : null), querySelectorAll: () => [], querySelector: () => null });
  const { createTeamsController } = await import("./teams-controller.js");
  void createTeamsController({}).openTeamDetail("t1");
  const places = String(el("team-members").innerHTML);
  expect(places.match(/team-member-row is-skeleton/g)).toHaveLength(3);
  expect(places.match(/aria-hidden="true"/g)).toHaveLength(3);
});
