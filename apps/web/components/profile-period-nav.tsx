"use client";

import Link, { useLinkStatus } from "next/link";
import { PERIOD_LABEL, PERIODS, type Period } from "@/lib/periods";

/** One range choice updates the profile summary, model table, chart, and dated ledger. */
export function ProfilePeriodNav({ handle, active }: { handle: string; active: Period }) {
  return (
    <nav aria-label="Profile period" className="flex flex-wrap gap-2.5">
      {PERIODS.map((period) => (
        <Link
          key={period}
          href={`/u/${handle}?period=${period}`}
          aria-current={period === active ? "page" : undefined}
          aria-label={period === "all" ? "All recorded usage" : `Rolling last ${PERIOD_LABEL[period]}`}
          prefetch={false}
          scroll={false}
          className="rounded-full no-underline focus-visible:outline-3 focus-visible:outline-offset-3 focus-visible:outline-accent"
        >
          <PeriodLabel period={period} active={period === active} />
        </Link>
      ))}
    </nav>
  );
}

function PeriodLabel({ period, active }: { period: Period; active: boolean }) {
  const { pending } = useLinkStatus();
  const label = PERIOD_LABEL[period];
  return (
    <span
      className={`press display relative inline-flex h-11 min-w-[5.5rem] items-center justify-center rounded-full px-3.5 text-[0.85rem] leading-none tracking-[0.04em] [--lift:3px] sm:h-9 ${
        pending ? "bg-gold-soft text-ink ring-2 ring-accent" : active ? "bg-ink text-paper" : "bg-surface text-ink"
      }`}
    >
      <span className={pending ? "invisible" : undefined}>{label}</span>
      {pending && <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center text-xs">Loading…</span>}
      <span role="status" className="sr-only">{pending ? `Loading ${label}` : ""}</span>
    </span>
  );
}
