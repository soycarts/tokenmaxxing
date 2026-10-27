import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProfileView } from "@/components/profile-view";
import type { ProfilePage } from "./data";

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
  it("renders seven exact UTC dates and token counts with a recorded upload time", () => {
    const html = renderToStaticMarkup(createElement(ProfileView, { p: profile, days: 7 }));
    expect(html).toContain("Last device sync:");
    expect(html).toContain("reloading this page does not sync it");
    expect(html).toContain('dateTime="2026-09-30T14:35:00Z"');
    expect(html).toContain("2026-09-30 14:35 UTC");
    expect(html).toContain("2026-09-24 to 2026-09-30");
    expect(html).toContain("Daily totals (UTC)");
    expect(html).toContain("Last 7 calendar dates");
    expect(html).toContain("rolling 30-day window");
    expect(html).toContain('dateTime="2026-09-24"');
    expect(html).not.toContain('dateTime="2026-09-23"');
    expect(html).toContain("1,029");
    expect(html).toContain("$29.25");
    expect(html).toContain("days=30#daily");
  });

  it("renders all thirty dates and identifies weekly upload buckets", () => {
    const html = renderToStaticMarkup(createElement(ProfileView, { p: { ...profile, granularity: "week", last_push_at: null }, days: 30 }));
    expect(html).toContain('dateTime="2026-09-01"');
    expect(html).toContain('dateTime="2026-09-30"');
    expect(html).toContain("No uploads yet");
    expect(html).toContain("Weekly upload totals appear on the Monday their week starts.");
    expect(html).toContain("Last 30 calendar dates");
    expect(html).toContain("Week starts (UTC)");
  });
});
