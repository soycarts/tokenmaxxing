/**
 * 30-day spend sparkline as inline SVG. Bars, because days with zero usage should read as gaps.
 * The latest day is the gold one.
 */
export function Sparkline({ days }: { days: { day: string; usd: number }[] }) {
  const w = 300;
  const h = 72;
  const values = days.map((d) => ({ day: d.day, usd: Number(d.usd) || 0 }));
  const n = Math.max(values.length, 1);
  const max = Math.max(...values.map((d) => d.usd), 0);
  const gap = 2.5;
  const bw = Math.max(0.5, (w - gap * (n - 1)) / n);
  const total = values.reduce((s, d) => s + d.usd, 0);
  const label = `API-equivalent spend per day over the last ${values.length} days, $${total.toFixed(2)} in total`;

  return (
    <svg viewBox={`-1 -1 ${w + 2} ${h + 4}`} className="h-20 w-full" preserveAspectRatio="none" role="img" aria-label={label}>
      <title>{label}</title>
      {values.map((d, i) => {
        const bh = max > 0 ? Math.max((d.usd / max) * h, d.usd > 0 ? 2.5 : 0) : 0;
        const last = i === values.length - 1;
        return (
          <rect
            key={d.day}
            x={i * (bw + gap)}
            y={h - bh}
            width={bw}
            height={bh}
            rx={Math.min(bw / 3, 2)}
            fill={last ? "var(--gold)" : "var(--candy-peri)"}
            stroke={last ? "var(--edge)" : "none"}
            strokeWidth={last ? 1.5 : 0}
            vectorEffect="non-scaling-stroke"
          >
            <title>{`${d.day}: $${d.usd.toFixed(2)}`}</title>
          </rect>
        );
      })}
      <line x1="0" x2={w} y1={h + 1} y2={h + 1} stroke="var(--ink)" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
