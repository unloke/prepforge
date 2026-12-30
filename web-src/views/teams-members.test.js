import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The members of an open team: who can be made what, and what the dialogs say
// before a team changes hands or someone goes.
const calls = vi.hoisted(() => ({ api: [], confirms: [], answer: true, detail: null }));
vi.mock("../core/api.js", () => ({
  api: vi.fn(async (path, options) => {
    if (!options) return calls.detail;
    calls.api.push([options.method, path, options.body && JSON.parse(options.body)]);
    return {};
  }),
  currentOwnerId: () => "u1", postJson: vi.fn(), setStatus: vi.fn(), setStatusError: vi.fn(),
}));
vi.mock("../core/state.js", () => ({
  appState: { accountUserId: "u1", ownerGeneration: 0 }, teamsState: { teams: [{ id: "t1", role: "owner" }], selectedTeamId: "t1" },
}));
vi.mock("../core/modals.js", () => ({
  showConfirmModal: vi.fn(async (options) => { calls.confirms.push(options); return calls.answer; }), showInputModal: vi.fn(),
}));
vi.mock("../shape.js", () => ({ paintShape: () => false }));
vi.mock("./teams.js", () => ({ createTeamsView: () => ({
  loadTeams: async () => {}, renderTeamsList() {}, renderTeamSharedRepertoires() {}, renderTeamTabCounts() {}, selectTeamPane() {},
}) }));
const { createTeamsController } = await import("./teams-controller.js");

let members;
beforeEach(() => {
  Object.assign(calls, { api: [], confirms: [], answer: true });
  members = { innerHTML: "", controls: [], querySelectorAll(selector) {
    return [...String(this.innerHTML).matchAll(new RegExp(`<(?:select|button)[^>]*${selector.slice(1)}[^>]*>`, "g"))].map(([tag]) => {
      const data = (name) => tag.match(new RegExp(`data-${name}="([^"]*)"`))?.[1];
      const control = { selector, dataset: { userId: data("user-id"), userName: data("user-name"), self: data("self") },
        addEventListener(_, run) { this.run = run; } };
      this.controls.push(control);
      return control;
    });
  } };
  const plain = () => ({ setAttribute() {}, querySelectorAll: () => [], dataset: {}, style: {} });
  const elements = { "team-members": members };
  vi.stubGlobal("document", { getElementById: (id) => (elements[id] ||= plain()), querySelectorAll: () => [], querySelector: () => null });
});
afterEach(() => vi.unstubAllGlobals());

const open = async (role, invite) => {
  calls.detail = { id: "t1", name: "Club", role, invite, shared_repertoires: [], members: [
    { user_id: "u1", display_name: "ann", role }, { user_id: "u2", display_name: "bob", role: "member" }] };
  const teams = createTeamsController({ refreshDashboardRepertoires: async () => {} });
  await teams.openTeamDetail("t1");
  return (selector, user) => members.controls.find((c) => c.selector === selector && c.dataset.userId === user);
};

it("only the owner can hand the team over, after saying yes", async () => {
  const control = await open("owner");
  expect(String(members.innerHTML)).toContain('<option value="owner">Owner</option>');
  const select = control(".team-role-select", "u2");
  select.value = "owner";
  calls.answer = false;
  await select.run();
  expect(calls.api).toEqual([]);
  calls.answer = true;
  await select.run();
  expect(calls.confirms.at(-1).title).toBe("Make bob the owner?");
  await vi.waitFor(() => expect(calls.api).toEqual([["PATCH", "/api/teams/t1/members/u2", { role: "owner" }]]));

  await open("admin");
  expect(String(members.innerHTML)).not.toContain('value="owner"');
});

it("removing someone says the invite link changes, when there is one", async () => {
  for (const [invite, said] of [[{ exists: true }, true], [{ exists: false }, false]]) {
    members.controls = [];
    const control = await open("owner", invite);
    await control(".team-remove", "u2").run();
    expect(calls.confirms.at(-1).body.includes("The invite link changes."), String(said)).toBe(said);
  }
});
