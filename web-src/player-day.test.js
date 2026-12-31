import { describe, expect, it } from "vitest";
import { localDateString, msLeftToday } from "./player-day.js";

describe("the player's day", () => {
  it("turns at 04:00, when reviews fall due", () => {
    expect(localDateString(new Date(2026, 11, 31, 23, 30))).toBe("2026-12-31");
    expect(localDateString(new Date(2027, 0, 1, 3, 59))).toBe("2026-12-31");
    expect(localDateString(new Date(2027, 0, 1, 4, 0))).toBe("2027-01-01");
  });

  it("counts down to that hour, before and after midnight", () => {
    const hours = (...at) => msLeftToday(new Date(...at)) / 3600000;
    expect(hours(2026, 11, 31, 23, 0)).toBe(5);
    expect(hours(2027, 0, 1, 2, 30)).toBe(1.5);
    expect(hours(2027, 0, 1, 4, 0)).toBe(24);
  });
});
