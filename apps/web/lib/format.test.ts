import { describe, expect, it } from "vitest";
import { formatDate, formatPct, formatRoi, formatTokens, formatUsd, roiOf } from "./format";

describe("format helpers", () => {
  it("formats token counts cleanly across unit and rounding boundaries", () => {
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(999.6)).toBe("1.0k");
    expect(formatTokens(1234)).toBe("1.2k");
    expect(formatTokens(99_960)).toBe("100k");
    expect(formatTokens(999_960)).toBe("1.0M");
    expect(formatTokens(317_500_000)).toBe("318M");
    expect(formatTokens(-150_000)).toBe("-150k");
    expect(formatTokens(null)).toBe("—");
  });

  it("formats ROI and percentage rounding boundaries cleanly", () => {
    expect(formatRoi(21.84)).toBe("21.8×");
    expect(formatRoi(99.96)).toBe("100×");
    expect(formatRoi(125.4)).toBe("125×");
    expect(formatRoi(NaN)).toBe("—");
    expect(formatPct(0.856)).toBe("86%");
    expect(formatPct(0.996)).toBe("99.6%");
    expect(formatPct(0.9996)).toBe("100%");
    expect(formatPct(1)).toBe("100%");
  });

  it("formats USD, dates, and roiOf", () => {
    expect(formatUsd(12.345)).toBe("$12.35");
    expect(formatUsd(1250)).toBe("$1,250");
    expect(formatUsd(1250, { cents: true })).toBe("$1,250.00");
    expect(formatDate("2026-09-22T13:45:00Z")).toBe("2026-09-22 13:45 UTC");
    expect(formatDate("invalid")).toBe("never");
    expect(roiOf(200, 100)).toBe(2);
    expect(roiOf(200, 0)).toBeNull();
  });
});
