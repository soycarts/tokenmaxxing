import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProfileView } from "@/components/profile-view";
import type { ProfilePage } from "./data";
import { parsePeriod } from "./periods";

const daily = Array.from({ length: 30 }, (_, i) => ({
  day: `2026-09-${String(i + 1).padStart(2, "0")}`,
  tokens: i + 1000,
  usd: i + 0.25,
}));

const profile = {
  handle: "carter",
  display_name: null,
  avatar_url: null,
  public: false,
  is_you: false,
  plans: {},
  period: "month",
  period_days: 30,
  plan_monthly_usd: 0,
  plan_period_usd: 0,
  api_equiv_usd: 0,
  tokens_total: 0,
  output_tokens: 0,
  cache_read_ratio: 0,
  unpriced_tokens: 0,
  sources: [],
  models: [],
  daily,
  last_push_at: "2026-09-30T14:35:00Z",
} satisfies ProfilePage;

describe("profile usage dates", () => {
  it("accepts the 90-day period", () => {
    expect(parsePeriod("quarter")).toBe("quarter");
  });

  it("renders seven exact UTC dates and token counts with a recorded upload time", () => {
    const html = renderToStaticMarkup(createElement(ProfileView, { p: { ...profile, period: "week" } }));
    expect(html).toContain("Last device sync:");
    expect(html).toContain("reloading this page does not sync it");
    expect(html).toContain('dateTime="2026-09-30T14:35:00Z"');
    expect(html).toContain("2026-09-30 14:35 UTC");
    expect(html).toContain("2026-09-24 to 2026-09-30");
    expect(html).toContain("Daily totals (UTC)");
    expect(html).toContain("Last 7 UTC calendar dates");
    expect(html).toContain("Rolling last 7 days");
    expect(html).toContain("as of 2026-09-30 UTC");
    expect((html.match(/aria-label="Profile period"/g) ?? [])).toHaveLength(1);
    expect((html.match(/aria-current="page"/g) ?? [])).toHaveLength(1);
    expect(html).toContain('aria-label="Rolling last 7 days"');
    expect(html).toContain("rolling 7-day window");
    expect(html).toContain('dateTime="2026-09-24"');
    expect(html).not.toContain('dateTime="2026-09-23"');
    expect(html).toContain("1,029");
    expect(html).toContain("$29.25");
    expect(html).toContain("period=month");
    expect(html).not.toContain("days=30");
  });

  it("renders all thirty dates and identifies weekly upload buckets", () => {
    const html = renderToStaticMarkup(createElement(ProfileView, { p: { ...profile, granularity: "week", last_push_at: null } }));
    expect(html).toContain('dateTime="2026-09-01"');
    expect(html).toContain('dateTime="2026-09-30"');
    expect(html).toContain("No uploads yet");
    expect(html).toContain("Weekly upload totals appear on the Monday their week starts.");
    expect(html).toContain("Last 30 UTC calendar dates");
    expect(html).toContain("Week starts (UTC)");
  });

  it("renders 90 UTC dates with a matching rolling summary and model period", () => {
    const days90 = Array.from({ length: 90 }, (_, i) => ({
      day: new Date(Date.UTC(2026, 6, 3 + i)).toISOString().slice(0, 10),
      tokens: i + 1,
      usd: i + 0.25,
    }));
    const html = renderToStaticMarkup(createElement(ProfileView, { p: { ...profile, period: "quarter", daily: days90 } }));
    expect(html).toContain("Last 90 UTC calendar dates");
    expect(html).toContain("Rolling last 90 days");
    expect(html).toContain("rolling 90-day window");
    expect(html).toContain("By model, 90 days");
    expect(html).toContain('dateTime="2026-07-03"');
    expect(html).toContain('dateTime="2026-09-30"');
    expect((html.match(/dateTime="2026-\d\d-\d\d"/g) ?? []).length).toBe(90);
    expect(html).toContain("period=quarter");
    expect(html).not.toContain("days=90");
  });

  it("labels the all-time total while dating its shorter ledger", () => {
    const html = renderToStaticMarkup(createElement(ProfileView, { p: { ...profile, period: "all" } }));
    expect(html).toContain("All recorded usage · as of 2026-09-30 UTC");
    expect(html).toContain("Recent 30 UTC calendar dates");
    expect(html).toContain("the summary above covers all recorded usage");
  });
});
