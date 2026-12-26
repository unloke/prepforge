import { afterEach, describe, expect, it, vi } from "vitest";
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

const LINE = { ucis: UCIS, sans: ["e4", "c6", "Nf3", "d5"], suggestedReply: { uci: "e4d5" } };

it("shows one strip of moves between two permanent step controls", () => {
  const nav = String(scoutBoardNavHtml(LINE));
  expect(nav.match(/data-ft-step=/g)).toHaveLength(2);
  expect(nav.match(/data-ply=/g)).toHaveLength(4);
  expect(nav).toContain('data-ply="4">d5</button>');
  expect(nav).not.toMatch(/ft-tick|Reset|focus-reset/);
});

describe("bindScoutBoardScrub", () => {
  afterEach(() => vi.unstubAllGlobals());

  function harness() {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const events = {};
    const moves = LINE.sans.map((san, i) => ({
      dataset: { ply: String(i + 1) }, offsetLeft: i * 40, offsetWidth: 40,
      closest(sel) { return sel === ".ft-move" ? this : null; },
    }));
    const steps = [-1, 1].map((ftStep) => ({
      dataset: { ftStep }, closest(sel) { return sel === "[data-ft-step]" ? this : null; },
    }));
    const nav = {
      clientWidth: 80, offsetLeft: 0, scrollLeft: 0,
      querySelectorAll: () => steps,
      querySelector: (sel) => moves.find((move) => sel.includes('"' + move.dataset.ply + '"')),
      addEventListener(type, fn) { (events[type] ??= new Set()).add(fn); },
      removeEventListener(type, fn) { events[type].delete(fn); },
    };
    const wrap = {}, output = {};
    const side = {
      querySelector: (sel) => ({
        ".scout-miniboard-wrap": wrap, ".scout-board-nav output": output,
        ".scout-board-nav": nav, ".ft-moves": nav,
      })[sel],
    };
    const fire = (type, target, pointerType = "mouse") => {
      for (const fn of events[type]) fn({ target, pointerType });
    };
    const bind = (line) => bindScoutBoardScrub(side, line, "white", RENDERERS);
    bind(LINE);
    return { nav, wrap, output, steps, moves, fire, bind, events };
  }

  it("previews and restores the position without moving the strip or changing the step controls", () => {
    const { nav, wrap, output, steps, moves, fire } = harness();
    const left = nav.scrollLeft;
    expect(String(wrap.innerHTML)).toContain("scout-reply-arrow");
    fire("pointerover", moves[1]);
    expect(output.textContent).toBe("1… c6");
    expect(String(wrap.innerHTML)).not.toContain("scout-reply-arrow");
    expect(nav.scrollLeft).toBe(left);
    expect(steps[1].disabled).toBe(true);
    fire("pointerleave");
    expect(nav.scrollLeft).toBe(left);
    expect(output.textContent).toBe("2… d5");
    expect(String(wrap.innerHTML)).toContain("scout-reply-arrow");
  });

  it("locks a tap and steps from the chosen move, even after a preview", () => {
    const { steps, moves, fire, output } = harness();
    fire("pointerover", moves[1], "touch");
    expect(output.textContent).toBe("2… d5");
    fire("click", moves[0]);
    fire("pointerover", moves[3]);
    fire("pointerleave");
    expect(output.textContent).toBe("1. e4");
    fire("click", steps[0]);
    expect(output.textContent).toBe("Start");
    expect(steps[0].disabled).toBe(true);
    fire("click", steps[1]);
    expect(output.textContent).toBe("1. e4");
    fire("click", moves[3]);
    expect(steps[1].disabled).toBe(true);
  });

  it("replaces the previous line's listeners when selection changes", () => {
    const { bind, events, fire, moves, output, wrap } = harness();
    bind({ ucis: ["d2d4", "g8f6", "c2c4"], sans: ["d4", "Nf6", "c4"] });
    for (const group of Object.values(events)) expect(group.size).toBe(1);
    fire("click", moves[1]);
    expect(String(wrap.innerHTML)).toContain('data-square="d4"');
    expect(output.textContent).toBe("1… Nf6");
  });
});
