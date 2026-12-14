const usd0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function formatUsd(n: number | null | undefined, opts: { cents?: boolean } = {}): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  if (opts.cents || Math.abs(n) < 100) return usd2.format(n);
  return usd0.format(n);
}

/** 1234 → 1.2k, 317_500_000 → 318M (drops decimal at >= 100 within each unit). */
export function formatTokens(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  const units: [number, number, string][] = [
    [1e12, 999.5e9, "T"],
    [1e9, 999.5e6, "B"],
    [1e6, 999.5e3, "M"],
    [1e3, 999.5, "k"],
  ];
  for (const [size, threshold, suffix] of units) {
    if (abs >= threshold) {
      const v = n / size;
      return `${Math.round(Math.abs(v) * 10) >= 1000 ? v.toFixed(0) : v.toFixed(1)}${suffix}`;
    }
  }
  return String(Math.round(n));
}

export function formatRoi(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return `${Math.round(Math.abs(n) * 10) >= 1000 ? n.toFixed(0) : n.toFixed(1)}×`;
}

export function formatPct(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return `${(n * 100).toFixed(n >= 0.995 && Math.round(n * 1000) < 1000 ? 1 : 0)}%`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "never";
  return d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

/** API-equivalent value as a multiple of what the plans cost over the same period; null without a plan. */
export function roiOf(apiEquivUsd: number, planPeriodUsd: number): number | null {
  return planPeriodUsd > 0 ? apiEquivUsd / planPeriodUsd : null;
}
