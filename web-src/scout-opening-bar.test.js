import { describe, expect, it } from "vitest";

import { bindOpeningBar, renderOpeningBarHtml } from "./scout-opening-bar.js";

const MOVES = [
  { uci: "e2e4", san: "e4", share: 0.58, scorePct: 54, gameCount: 42 },
  { uci: "d2d4", san: "d4", share: 0.3, scorePct: 61, gameCount: 22 },
  { uci: "g1f3", san: "Nf3", share: 0.12, scorePct: 40, gameCount: 9 },
];

describe("renderOpeningBarHtml", () => {
  it("renders nothing without moves", () => {
    expect(renderOpeningBarHtml([])).toBe("");
    expect(renderOpeningBarHtml(null)).toBe("");
  });

  it("draws one proportional segment per move with its numbers in the data", () => {
    const html = String(renderOpeningBarHtml(MOVES, { label: "Rival's first moves" }));
    expect(html).toContain("scout-opening-bar");
    expect(html).toContain("scout-sub-label");
    expect(html).toContain("Rival&#39;s first moves");
    expect(html.match(/class="sob-seg/g)).toHaveLength(3);
    expect(html).toContain('data-first-filter="e2e4"');
    expect(html).toContain('style="flex-grow:58"');
    expect(html).toContain('style="flex-grow:12"');
    expect(html).toContain('data-share="58%"');
    expect(html).toContain('data-games="42"');
    expect(html).toContain('aria-label="Rival&#39;s first moves"');
    expect(html).toContain("scout-opening-readout");
    expect(html).toContain("data-opening-clear");
    // A floor keeps a thin segment clickable.
    expect(html).not.toContain('style="flex-grow:0"');
  });

  it("tints a segment for you, and only once its games prove it", () => {
    const moves = [
      { uci: "e2e4", san: "e4", share: 0.5, scorePct: 80, gameCount: 60, w: 48, d: 0, l: 12 },
      { uci: "d2d4", san: "d4", share: 0.45, scorePct: 20, gameCount: 54, w: 11, d: 0, l: 43 },
      { uci: "g1f3", san: "Nf3", share: 0.05, scorePct: 100, gameCount: 3, w: 3, d: 0, l: 0 },
    ];
    const html = String(renderOpeningBarHtml(moves, { baseline: 52 }));
    expect(html).toMatch(/sob-seg is-down[^>]*data-first-filter="e2e4"/); // they win there
    expect(html).toMatch(/sob-seg is-up[^>]*data-first-filter="d2d4"/);
    expect(html).toMatch(/sob-seg"[^>]*data-first-filter="g1f3"/);
  });

  it("says how much the listed moves leave out", () => {
    expect(String(renderOpeningBarHtml(MOVES))).not.toContain("Other");
    expect(String(renderOpeningBarHtml(MOVES.slice(0, 2)))).toMatch(/sob-other[^>]*><b>Other<\/b> <small>12%/);
  });

  it("marks the active filter segment", () => {
    const html = String(renderOpeningBarHtml(MOVES, { activeUci: "d2d4" }));
    expect(html).toMatch(/sob-seg[^"]*is-active[^>]*data-first-filter="d2d4"[^>]*aria-pressed="true"/);
  });
});

describe("bindOpeningBar", () => {
  // Minimal fake DOM: the binder reads sections, segments, rows, the readout
  // and the clear button through querySelector(All) and event delegation.
  function harness() {
    const listeners = {};
    const readout = { textContent: "" };
    const clearBtn = { hidden: true };
    const segs = MOVES.map((m) => {
      const classes = new Set(["sob-seg"]);
      const seg = {
        dataset: { firstFilter: m.uci, san: m.san, share: `${Math.round(m.share * 100)}%`, score: String(m.scorePct), games: String(m.gameCount) },
        classList: {
          contains: (c) => classes.has(c),
          toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
        },
        attrs: {},
        setAttribute(name, value) { this.attrs[name] = value; },
        closest(sel) { return sel === ".sob-seg" ? seg : null; },
      };
      return seg;
    });
    const rows = [
      { dataset: { lineKey: "e2e4>e7e5" }, hidden: false },
      { dataset: { lineKey: "e2e4" }, hidden: false },
      { dataset: { lineKey: "d2d4>d7d5" }, hidden: false },
    ];
    const sectionEl = {
      querySelector: (sel) => {
        if (sel === ".sob-track") return {};
        if (sel === ".scout-opening-readout") return readout;
        if (sel === "[data-opening-clear]") return clearBtn;
        if (sel === ".sob-seg.is-active") return segs.find((s) => s.classList.contains("is-active")) || null;
        if (sel.startsWith(".sob-seg[data-first-filter=")) {
          const uci = /data-first-filter="([^"]+)"/.exec(sel)[1];
          return segs.find((s) => s.dataset.firstFilter === uci) || null;
        }
        return null;
      },
      querySelectorAll: (sel) => {
        if (sel === ".scout-line[data-line-key]") return rows;
        if (sel === ".sob-seg") return segs;
        return [];
      },
      addEventListener: (type, fn) => {
        listeners[type] = fn;
      },
    };
    bindOpeningBar(sectionEl);
    return { listeners, readout, clearBtn, segs, rows };
  }

  it("reads out the hovered segment and clears on leave", () => {
    const { listeners, readout, segs } = harness();
    listeners.pointerover({ target: segs[0] });
    expect(readout.textContent).toBe("1. e4 · 42 games · 54%");
    listeners.pointerout({ target: segs[0] });
    expect(readout.textContent).toBe("");
  });

  it("filters rows to the clicked first move and marks the segment", () => {
    const { listeners, rows, segs, clearBtn } = harness();
    listeners.click({ target: segs[0] });
    expect(rows[0].hidden).toBe(false); // e2e4>e7e5 starts with e2e4>
    expect(rows[1].hidden).toBe(false); // exactly e2e4
    expect(rows[2].hidden).toBe(true); // d2d4… is filtered out
    expect(segs[0].classList.contains("is-active")).toBe(true);
    expect(segs[0].attrs["aria-pressed"]).toBe("true");
    expect(clearBtn.hidden).toBe(false);
  });

  it("toggles off when the active segment is clicked again", () => {
    const { listeners, rows, segs, clearBtn } = harness();
    listeners.click({ target: segs[0] });
    listeners.click({ target: segs[0] });
    expect(rows.every((row) => !row.hidden)).toBe(true);
    expect(segs[0].classList.contains("is-active")).toBe(false);
    expect(clearBtn.hidden).toBe(true);
  });

  it("clears through the All button and restores the active readout on hover-out", () => {
    const { listeners, rows, readout, segs } = harness();
    listeners.click({ target: segs[2] });
    expect(rows[0].hidden).toBe(true);
    // Hovering another segment previews it, leaving returns to the active one.
    listeners.pointerover({ target: segs[0] });
    expect(readout.textContent).toContain("e4");
    listeners.pointerout({ target: segs[0] });
    expect(readout.textContent).toBe("1. Nf3 · 9 games · 40%");
    const clearTarget = { closest: (sel) => (sel === "[data-opening-clear]" ? {} : null) };
    listeners.click({ target: clearTarget });
    expect(rows.every((row) => !row.hidden)).toBe(true);
  });
});
