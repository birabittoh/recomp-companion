import { describe, expect, it } from "vitest";
import { formatDistance, formatSeconds, formatStat } from "../src/format";

describe("formatStat", () => {
  it("formats seconds as hours and minutes", () => {
    expect(formatStat(41 * 3600 + 12 * 60 + 5, "seconds")).toBe("41h 12m");
    expect(formatStat(3600, "seconds")).toBe("1h 00m");
    expect(formatSeconds(125)).toBe("2m 05s");
    expect(formatSeconds(9)).toBe("9s");
    expect(formatSeconds(-4)).toBe("0s");
  });
  it("formats currency and count with grouping", () => {
    expect(formatStat(1234567, "currency")).toBe("1,234,567");
    expect(formatStat(48210.4, "count")).toBe("48,210");
  });
  it("formats percent with at most one decimal", () => {
    expect(formatStat(42.54, "percent")).toBe("42.5%");
    expect(formatStat(100, "percent")).toBe("100%");
  });
  it("formats distance in metres and kilometres", () => {
    expect(formatDistance(850)).toBe("850 m");
    expect(formatDistance(12400)).toBe("12.4 km");
    expect(formatStat(250000, "distance")).toBe("250 km");
  });
  it("falls back to raw numbers", () => {
    expect(formatStat(3.14159, "raw")).toBe("3.14");
    expect(formatStat(7, undefined)).toBe("7");
    expect(formatStat(undefined, "count")).toBe("-");
  });
});
