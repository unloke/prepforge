import { describe, expect, it } from "vitest";
import { cssSource } from "../test-styles-source.js";

const CHART_STYLES = cssSource("views/analyze-chart.css");

// The phone pins the board: the evaluation band over it, the open pillar under
// it, the pillar tabs on the thumb bar. Every band shares the screen's gutter.
describe("Analyze on a phone", () => {
  const phone = CHART_STYLES.slice(CHART_STYLES.indexOf("@media (max-width: 760px) and (orientation: portrait)"));

  it("sets the evaluation over the board as one fixed band on the gutter", () => {
    const band = phone.match(/#view-analyze #analysis-eval-card \{[^}]*\}/)[0];
    expect(band).toMatch(/order: 0/);
    expect(band).toMatch(/height: var\(--phone-eval-h\)/);
    expect(band).toMatch(/padding: 6px var\(--phone-gutter\)/);
    // 64px, not 56: the readout is a whole line and the graph under it has to
    // stay clear of the curve it names.
    expect(phone).toMatch(/--phone-eval-h: 64px/);
  });

  // The position's number is the live engine's: it rides the bar over the
  // board and leaves with the engine, so the band is the graph alone.
  it("puts the eval figure on the engine bar, not in the band", () => {
    expect(phone).toMatch(/#view-analyze #analysis-eval-card \.ev-head \{ display: none; \}/);
    expect(phone).toMatch(/#view-analyze \.eval-rail-fill \{[^}]*transform: scaleX\(var\(--white-share, 0\.5\)\)/);
    // The engine's slot is kept while it is off, so the board never moves.
    expect(phone).toMatch(/#view-analyze \.eval-rail\[hidden\] \{[^}]*opacity: 0;/);
    expect(phone).toMatch(/#view-analyze #analysis-eval-card \{[^}]*padding: 6px var\(--phone-gutter\) calc\(var\(--phone-rail-h\) \+ 4px\);/);
  });

  // The band is positioned, opaque and later in the DOM than the bar; WebKit
  // paints positioned flex items in DOM order, so the bar needs its own layer
  // or the band hides it on an iPhone.
  it("paints the engine bar above the evaluation band", () => {
    expect(phone).toMatch(/#view-analyze \.eval-rail \{[^}]*position: relative;[^}]*z-index: 1;/);
  });

  it("keeps the pillar tabs on the thumb bar at a 44px target, the coach among them", () => {
    expect(phone).toMatch(/--phone-tabs-h: 44px/);
    expect(phone).toMatch(/\.an-panes > \.an-tabs \{[^}]*order: 2;[^}]*height: var\(--phone-tabs-h\)/);
    expect(phone).toMatch(/\.an-tab\[data-pane="coach"\]:not\(\[hidden\]\) \{ display: block; \}/);
    // The score sheet is a pane, not dropped.
    expect(phone).toMatch(/\.moves-pane > \.moves-grid \{ max-height: none;/);
  });

  it("keeps every pane and the coach on the phone gutter", () => {
    expect(phone).toMatch(/\.an-pane \{[^}]*padding: 8px var\(--phone-gutter\)/);
    expect(phone).toMatch(/#analysis-explain \{[^}]*padding: \d+px var\(--phone-gutter\)/);
  });

  it("keeps Analyze in the thumb bar whichever pillar is open", () => {
    expect(phone).toMatch(/#view-analyze:not\(\[data-pane="coach"\]\) #analysis-explain \.cc-head > :not\(#analyze-actions\) \{ display: none; \}/);
  });

  it("paints the Humans picks at their words' height with a full thumb target", () => {
    expect(phone).toMatch(/#analysis-explain \.hp \{ position: relative; flex-shrink: 0; height: 28px;/);
    expect(phone).toMatch(/#analysis-explain \.hp::after \{[^}]*inset: -8px 0;/);
    // A 32px row: five picks fit across 390px and the verdict keeps three lines.
    expect(phone).toMatch(/#analysis-explain \.coach-maia \{[^}]*height: 32px/);
  });

  // The graph is the same win-chance series: the band carries no meter.
  it("does not repeat the graph's win share in the band", () => {
    expect(phone).not.toMatch(/#analysis-eval-card \.ev-meter \{ display: block/);
  });
});
