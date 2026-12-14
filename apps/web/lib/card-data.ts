import type { CardData } from "./card";
import type { ProfilePage } from "./data";
import { roiOf } from "./format";
import { DAYS_PER_MONTH } from "./plans";

/** The numbers a card shows, from the same profile_page document the profile renders. */
export function cardDataFromProfile(p: ProfilePage): CardData {
  const monthly = Number(p.plans_monthly_usd ?? p.plan_monthly_usd) || 0;
  const days = Number(p.period_days) || 0;
  const rawPeriod = Number(p.plan_period_usd) || 0;
  const periodCost = rawPeriod > 0 ? rawPeriod : monthly > 0 && days > 0 ? (monthly * days) / DAYS_PER_MONTH : 0;
  const usd = Number(p.api_equiv_usd) || 0;
  return {
    handle: p.handle,
    period: p.period,
    api_equiv_usd: usd,
    roi: roiOf(usd, periodCost),
    daily: (p.daily ?? []).map((d) => ({ day: d.day, usd: Number(d.usd) || 0 })),
    models: (p.models ?? []).map((m) => ({ model: m.model, usd: Number(m.usd) || 0, priced: m.priced })),
  };
}
