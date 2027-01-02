import { expect, it } from "vitest";
import postcss from "postcss";
import { hoverForMice } from "./hover-css.mjs";

const out = (css) => postcss([hoverForMice()]).process(css, { from: undefined }).css.replace(/\s*([{}])\s*/g, " $1 ").replace(/\s+/g, " ").trim();

it("keeps hover styles off a touch screen, and everything else on it", () => {
  expect(out(".a:hover { color: red }")).toBe("@media (hover: hover) { .a:hover { color: red } }");
  expect(out(".a:hover, .a:focus-visible { color: red }"))
    .toBe(".a:focus-visible { color: red } @media (hover: hover) { .a:hover { color: red } }");
  expect(out(".a:is(:hover, .is-active) { color: red }"))
    .toBe(".a:is(.is-active) { color: red } @media (hover: hover) { .a:is(:hover, .is-active) { color: red } }");
  const not = ".n:not([x], :hover) .c { opacity: 0 }", media = "@media (hover: hover) { .a:hover { color: red } }";
  expect(out(not)).toBe(not);
  expect(out(media)).toBe(media);
});
