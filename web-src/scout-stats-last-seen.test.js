import { describe, expect, it } from "vitest";

import { formatLastSeenShort } from "./scout-report-metrics.js";

describe("formatLastSeenShort", () => {
  it("fits the row cell and keeps the year only for another year", () => {
    expect(formatLastSeenShort({ lastDatestamp: Date.UTC(2014, 9, 15), daysAgo: 4000 })).toBe("Oct 2014");
    expect(formatLastSeenShort({ lastDatestamp: Date.now(), daysAgo: 0 })).toBe("today");
    expect(formatLastSeenShort({ lastDatestamp: Date.now(), daysAgo: 5 })).toBe("5 days ago");
    expect(formatLastSeenShort(null)).toBe("");
  });
});
