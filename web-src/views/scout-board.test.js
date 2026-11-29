import { describe, expect, it } from "vitest";
import { html as safeHtml } from "../html.js";

import {
  bindScoutBoardScrub,
  renderScoutBoardHtml,
  scoutBoardNavHtml,
  scoutPositionAtPly,
} from "./scout-board.js";

const RENDERERS = {
  parseFenBoard: (fen) => {
    const squares = {};
    fen.split(" ")[0].split("/").forEach((rankText, rankIndex) => {
      let fileIndex = 0;
      const rank = 8 - rankIndex;
      for (const char of rankText) {
        if (/\d/.test(char)) fileIndex += Number(char);
        else {
          squares[`${"abcdefgh"[fileIndex]}${rank}`] = char;
          fileIndex += 1;
        }
      }
    });
    return squares;
  },
  pieceSvg: (piece) => safeHtml`<svg data-piece="${piece}"></svg>`,
};

const UCIS = ["e2e4", "c7c6", "g1f3", "d7d5"];

describe("scoutPositionAtPly", () => {
  it("replays the line to any ply with the last move tracked", () => {
    const pos = scoutPositionAtPly(UCIS, 2, { viewColor: "white" });
    expect(pos.ply).toBe(2);
    expect(pos.total).toBe(4);
    expect(pos.lastUci).toBe("c7c6");
    expect(pos.fen).toContain(" w ");
    expect(pos.orientation).toBe("white");
    expect(pos.replyArrow).toBeNull();
    expect(scoutPositionAtPly(UCIS, 0).lastUci).toBeNull();
  });

  it("offers the reply arrow only at the line's end, and only when legal", () => {
    const end = scoutPositionAtPly(UCIS, 4, { suggestedReplyUci: "e4d5" });
    expect(end.replyArrow).toEqual({ from: "e4", to: "d5" });
    const mid = scoutPositionAtPly(UCIS, 3, { suggestedReplyUci: "e4d5" });
    expect(mid.replyArrow).toBeNull();
    // An illegal reply never fakes an arrow.
    const illegal = scoutPositionAtPly(UCIS, 4, { suggestedReplyUci: "a7a6" });
    expect(illegal.replyArrow).toBeNull();
  });

  it("clamps out-of-range plies and tolerates broken lines", () => {
    expect(scoutPositionAtPly(UCIS, 99).ply).toBe(4);
    expect(scoutPositionAtPly(["e2e4", "zz99"], 2)).toBeNull();
  });
});

describe("renderScoutBoardHtml", () => {
  it("draws the position with the last-move highlight and the reply arrow", () => {
    const pos = scoutPositionAtPly(UCIS, 4, { suggestedReplyUci: "e4d5" });
    const html = String(renderScoutBoardHtml(pos, RENDERERS));
    expect(html).toContain("scout-miniboard");
    expect(html).toContain('data-square="f3"');
    expect(html).toContain('class="replay-arrows scout-reply-arrow"');
    expect(html).toContain('class="t-good"');
    expect(html).toMatch(/scout-minisquare dark last|scout-minisquare light last/);
    // No arrow mid-line.
    const mid = String(renderScoutBoardHtml(scoutPositionAtPly(UCIS, 2), RENDERERS));
    expect(mid).not.toContain("scout-reply-arrow");
  });

  it("renders nothing without a position or renderers", () => {
    expect(renderScoutBoardHtml(null, RENDERERS)).toBe("");
    expect(renderScoutBoardHtml(scoutPositionAtPly(UCIS, 2), null)).toBe("");
  });
});

describe("scoutBoardNavHtml", () => {
  it("draws timeline ticks, the ply indicator and a hidden Reset", () => {
    const html = String(scoutBoardNavHtml(4));
    expect(html).toContain('class="focus-timeline scout-board-nav"');
    expect(html).toContain('data-ply="0"');
    expect(html).toContain('data-ply="4"');
    expect(html).toContain(">4 / 4</output>");
    expect(html).toContain("data-board-end hidden");
    expect(html).not.toContain("data-board-step");
  });
});

describe("bindScoutBoardScrub", () => {
  function harness() {
    const listeners = {};
    const titleListeners = {};
    const wrap = { innerHTML: "" };
    const stepper = { textContent: "" };
    const endBtn = { hidden: true };
    const title = {
      addEventListener: (type, fn) => {
        titleListeners[type] = fn;
      },
    };
    const sideEl = {
      querySelector: (sel) => {
        if (sel === ".scout-miniboard-wrap") return wrap;
        if (sel === ".scout-board-nav output") return stepper;
        if (sel === "[data-board-end]") return endBtn;
        if (sel === ".line-title-moves") return title;
        return null;
      },
      addEventListener: (type, fn) => {
        listeners[type] = fn;
      },
    };
    const line = { ucis: UCIS, suggestedReply: { uci: "e4d5" } };
    bindScoutBoardScrub(sideEl, line, "white", RENDERERS);
    const moveEl = (p) => {
      const el = {
        dataset: { p: String(p) },
        closest: (sel) => (sel.includes("line-title-moves") ? el : null),
      };
      return el;
    };
    return { listeners, titleListeners, wrap, stepper, endBtn, moveEl };
  }

  const htmlOf = (wrap) => String(wrap.innerHTML);

  it("starts at the line's end with the reply arrow on the board", () => {
    const { wrap, stepper, endBtn } = harness();
    expect(htmlOf(wrap)).toContain("scout-reply-arrow");
    expect(stepper.textContent).toBe("4 / 4");
    expect(endBtn.hidden).toBe(true);
  });

  it("previews a hovered title move without the reply arrow", () => {
    const { listeners, wrap, stepper, moveEl } = harness();
    listeners.pointerover({ target: moveEl(0) }); // first move e4 -> ply 1
    expect(htmlOf(wrap)).not.toContain("scout-reply-arrow");
    expect(htmlOf(wrap)).toContain('data-square="e4"');
    expect(stepper.textContent).toBe("1 / 4");
  });

  it("locks a clicked move and restores it when the pointer leaves the title", () => {
    const { listeners, titleListeners, wrap, moveEl } = harness();
    listeners.click({ target: moveEl(0) });
    expect(htmlOf(wrap)).toContain('data-square="e4"');
    listeners.pointerover({ target: moveEl(3) });
    titleListeners.pointerleave();
    expect(htmlOf(wrap)).toContain('data-square="e4"');
    expect(htmlOf(wrap)).not.toContain("scout-reply-arrow");
  });

  it("scrubs to any timeline tick and resets with Reset", () => {
    const { listeners, wrap, endBtn } = harness();
    const tick = (ply) => ({
      closest: (sel) => (sel === ".focus-timeline [data-ply]" ? { dataset: { ply: String(ply) } } : null),
    });
    listeners.click({ target: tick(3) });
    expect(endBtn.hidden).toBe(false);
    expect(htmlOf(wrap)).not.toContain("scout-reply-arrow");
    const endTarget = { closest: (sel) => (sel === "[data-board-end]" ? {} : null) };
    listeners.click({ target: endTarget });
    expect(htmlOf(wrap)).toContain("scout-reply-arrow");
  });

  it("rebinding the same side panel detaches the previous line's listeners", () => {
    // #scout-side is persistent: a second bind must replace the first line's
    // listeners, never stack them, or ticks repaint stale lines.
    const listenerList = { pointerover: [], click: [] };
    const wrap = { innerHTML: "" };
    const stepper = { textContent: "" };
    const sideEl = {
      querySelector: (sel) => {
        if (sel === ".scout-miniboard-wrap") return wrap;
        if (sel === ".scout-board-nav output") return stepper;
        if (sel === "[data-board-end]") return { hidden: true };
        if (sel === ".line-title-moves") return null;
        return null;
      },
      addEventListener: (type, fn) => listenerList[type].push(fn),
      removeEventListener: (type, fn) => {
        const at = listenerList[type].indexOf(fn);
        if (at >= 0) listenerList[type].splice(at, 1);
      },
    };
    const lineA = { ucis: UCIS, suggestedReply: { uci: "e4d5" } };
    const lineB = { ucis: ["d2d4", "g8f6", "c2c4"], suggestedReply: null };
    bindScoutBoardScrub(sideEl, lineA, "white", RENDERERS);
    expect(listenerList.click.length).toBe(1);
    bindScoutBoardScrub(sideEl, lineB, "white", RENDERERS);
    expect(listenerList.click.length).toBe(1);
    expect(listenerList.pointerover.length).toBe(1);

    const tick2 = {
      closest: (sel) => (sel === ".focus-timeline [data-ply]" ? { dataset: { ply: "2" } } : null),
    };
    for (const fn of listenerList.click) fn({ target: tick2 });
    // Only line B may paint: d4/d5 squares belong to B's Caro-free position,
    // while line A's c6 pawn structure must never reappear.
    expect(String(wrap.innerHTML)).toContain('data-square="d4"');
    expect(stepper.textContent).toBe("2 / 3");
    expect(String(wrap.innerHTML)).not.toContain("scout-reply-arrow");
  });
});
