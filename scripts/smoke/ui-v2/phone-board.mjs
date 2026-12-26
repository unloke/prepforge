// Full width when there is room. A short window keeps the board square
// and centered, leaving room for the active pane and the navigation bar.
import { hitAreaSource } from "./hit-area.mjs";

export async function checkPhoneBoard(page, { view, board, tabs = null, label = "" }) {
  await page.locator(`#${board}`).evaluate(async (el) => {
    await Promise.all(el.getAnimations().filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map((animation) => animation.finished.catch(() => {})));
  });
  const got = await page.evaluate(({ view, board, tabs, src }) => {
    const hitArea = eval(src);
    const root = document.getElementById(view);
    const b = document.getElementById(board)?.getBoundingClientRect();
    const bar = root?.querySelector(".board-bar")?.getBoundingClientRect();
    const peek = [...document.querySelectorAll(`#${view} [data-peek], #${view} .peek-grab, #${view} [data-drag-resize]`)]
      .filter((el) => el.getBoundingClientRect().height > 0).map((el) => el.className || el.tagName);
    const tabRows = tabs
      ? [...document.querySelectorAll(tabs)].filter((el) => el.getBoundingClientRect().height > 0).map((el) => {
        const r = el.getBoundingClientRect();
        const hit = hitArea(el);
        return { id: el.id || el.textContent.trim().slice(0, 12), h: Math.round(r.height), hit: hit.h };
      })
      : [];
    return {
      vw: document.documentElement.clientWidth,
      vh: visualViewport.height,
      barBottom: bar?.bottom,
      board: b ? { left: Math.round(b.left), width: Math.round(b.width), height: Math.round(b.height), bottom: b.bottom } : null,
      barTop: bar?.height ? bar.top : null,
      bar: bar && bar.height ? Math.round(bar.height) : null,
      peek,
      tabRows,
    };
  }, { view, board, tabs, src: hitAreaSource });
  const fails = [];
  const at = label ? `${label}: ` : "";
  if (!got.board) fails.push(`${at}#${board} is not on screen`);
  else {
    const expected = Math.min(got.vw, got.vh - 252);
    if (Math.abs(got.board.width - expected) > 1 || Math.abs(got.board.left * 2 + got.board.width - got.vw) > 1)
      fails.push(`${at}expected a centered ${expected}px board, got ${JSON.stringify(got.board)}`);
    if (got.barTop !== null && got.barBottom > got.vh + 1) fails.push(`${at}navigation below viewport: ${got.barBottom}`);
    if (Math.abs(got.board.width - got.board.height) > 1) fails.push(`${at}the board must be square, got ${JSON.stringify(got.board)}`);
    if (got.barTop !== null && got.barTop < got.board.bottom - 1) fails.push(`${at}the thumb bar must not cover any board rank, got ${JSON.stringify(got)}`);
  }
  if (got.bar !== null && got.bar !== 48) fails.push(`${at}the thumb bar is 48px, got ${got.bar}`);
  if (got.peek.length) fails.push(`${at}no peek sheet or drag handle on a board screen, got ${got.peek.join(", ")}`);
  for (const t of got.tabRows) {
    if (t.h > 37 || t.hit < 44) fails.push(`${at}tab "${t.id}" is drawn 36px with a 44px target, got drawn ${t.h} / target ${t.hit}`);
  }
  return { fails, got };
}
