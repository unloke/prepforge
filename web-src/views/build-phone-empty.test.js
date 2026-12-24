// The phone Build screen with nothing open is its empty card under the board.
// The board keeps the full width on every board screen (it never shrinks to
// make room), and only the region under it scrolls: the study itself stays put,
// so the board and the thumb bar never leave the screen on a 390x664 phone.
import { expect, it } from "vitest";
import { cssSource } from "../test-styles-source.js";

const phone = cssSource("phone.css");
const body = phone.slice(phone.lastIndexOf("@media (max-width: 760px)"));

it("keeps the board full width and lets the region under it scroll", () => {
  expect(body).toMatch(/\.study \.board-stack \{ width: 100vw; \}/);
  expect(body).not.toMatch(/--phone-reserve/);
  // It scrolls down only: sideways it would carry the 100vw board off the edge.
  expect(body).toMatch(/:is\(#view-analyze, #view-build, #view-train\) \.study \{ overflow-x: hidden; overflow-y: auto;/);
  expect(body).not.toMatch(/#build-sidebar > \.panel-body[^{]*\{ flex: 1 0 140px;/);
  // The thumb bar stays on screen while the study scrolls.
  expect(body).toMatch(/\.study \.board-bar \{ position: sticky; bottom: 0;/);
});
