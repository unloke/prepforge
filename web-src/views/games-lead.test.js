import { describe, expect, it } from "vitest";
import { gamesLeadHtml, pickGamesLead } from "./games-lead.js";
import { scoutLeadHtml } from "../scout-lead.js";

const game = (over = {}) => ({ move_san_history: ["e4", "d5", "exd5"], repertoire_name: "Scandi", ...over });
const forgot = {
  kind: "user-error", key: "k1", count: 3, departure_ply: 2, repertoire_name: "French",
  expected_move_san: "e6", expected_node_id: "n1", repertoire_id: "r1", sampleIndex: 1, sampleGame: game(),
};

describe("Games lead", () => {
  it("leads with a forgotten prepared move and offers to drill it", () => {
    const lead = pickGamesLead([game(), game()], [{ ...forgot, kind: "left-prep" }, forgot]);
    expect(lead).toMatchObject({ tone: "bad", act: "train", label: "Drill e6", index: 1 });
    const out = String(gamesLeadHtml(lead));
    expect(out).toContain("1… d5");
    expect(out).toContain('class="lead-move lead-mine">e6');
    expect(out).toContain(" in 3 games");
  });

  it("falls back to games outside every repertoire, then to a clean sample", () => {
    const outside = pickGamesLead([game(), game({ repertoire_name: null })], []);
    expect(outside).toMatchObject({ tone: "none", outside: 1, index: 1 });
    expect(String(gamesLeadHtml(pickGamesLead([game()], [])))).toContain("All 1 game stayed in your preparation.");
    expect(pickGamesLead([], [])).toBeNull();
  });
});

describe("Scout lead", () => {
  const top = { routeSupportGames: 6 };

  it("sets move runs in the UI face and acts on the plan's top row", () => {
    const out = String(scoutLeadHtml({ headline: "Hit them in 1. e4 c5 2. Nf3 (28%)." }, [top], "white"));
    expect(out).toContain('<b class="lead-move">1. e4 c5 2. Nf3</b>');
    expect(out).toContain('data-row-idx="0" data-color="white"');
    expect(out).toContain('data-lead-line="white"');
  });

  it("offers no action when the headline is not about the top row", () => {
    const out = String(scoutLeadHtml({ headline: "Only 4 games so far." }, [{ routeSupportGames: 2 }], "black"));
    expect(out).not.toContain("lead-actions");
    expect(scoutLeadHtml({ headline: "" }, [top], "white")).toBe("");
  });
});
