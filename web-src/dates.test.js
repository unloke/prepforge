import { expect, it } from "vitest";
import { shortDate, shortMoment } from "./dates.js";

const now = new Date("2026-12-29T12:00:00");

it("writes a day one way, whatever shape it arrives in", () => {
  const local = new Date(2026, 8, 28, 12);
  for (const value of [local, local.getTime(), local.toISOString(), "2026-09-28"]) expect(shortDate(value, now)).toBe("Sep 28");
  expect(shortDate("2025-03-02", now)).toBe("Mar 2, 2025");
  for (const nothing of ["", null, undefined, "not a date"]) expect(shortDate(nothing, now)).toBe("");
});

it("reads a server time without an offset as UTC", () => {
  expect(shortMoment("2026-09-28T12:00:00", now)).toBe(shortMoment("2026-09-28T12:00:00Z", now));
  expect(shortMoment("2026-09-28T12:00:00Z", now)).toMatch(/^Sep 2[789], \d\d:\d\d/);
  expect(shortMoment(null)).toBe("");
});
