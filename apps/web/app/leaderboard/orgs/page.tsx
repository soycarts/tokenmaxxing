import type { Metadata } from "next";
import Link from "next/link";
import { after } from "next/server";
import { Chips } from "@/components/chips";
import { MEDAL } from "@/components/leaderboard-board";
import { NotConfigured } from "@/components/not-configured";
import { SponsorRow, SponsorThisSpot } from "@/components/sponsor";
import { getOrgLeaderboard } from "@/lib/data";
import { getSponsor, recordImpression } from "@/lib/sponsors-data";
import { formatTokens, formatUsd } from "@/lib/format";
import { PERIOD_LABEL, PERIODS, parsePeriod } from "@/lib/periods";

export const metadata: Metadata = { title: "Orgs" };

export default async function OrgLeaderboardPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const period = parsePeriod((await searchParams).period);
  const [res, sponsor] = await Promise.all([getOrgLeaderboard(period), getSponsor("leaderboard:orgs")]);
  if (sponsor && res.configured && !res.error) after(() => recordImpression(sponsor, "leaderboard:orgs"));

  return (
    <div className="mx-auto max-w-6xl px-4 pt-10 sm:px-6 md:pt-14">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="display text-[3.4rem] sm:text-7xl lg:text-8xl">Orgs by value</h1>
        <Link href={`/leaderboard?period=${period}`} className="mb-2 font-semibold underline">
          People
        </Link>
      </div>
      <div className="mt-8 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="max-w-[62ch] text-ink-2">
          API-equivalent value summed over every member. Public orgs only. Start one from your account page.
        </p>
        <Chips label="Period" items={PERIODS.map((p) => ({ value: p, label: PERIOD_LABEL[p] }))} active={period} href={(p) => `/leaderboard/orgs?period=${p}`} />
      </div>

      <div className="mt-8">
        {!res.configured ? (
          <NotConfigured what="The org leaderboard will show up here" />
        ) : res.error ? (
          <p role="alert" className="font-semibold text-danger">The org leaderboard could not be loaded. Try again in a minute.</p>
        ) : res.data.length === 0 ? (
          <>
            {sponsor && (
              <div className="sticker mb-6 overflow-hidden">
                <SponsorRow s={sponsor} />
              </div>
            )}
            <div className="rounded-[22px] border-[2.5px] border-dashed border-edge px-6 py-8 sm:px-8">
              <div>
                <p className="display text-3xl">No public orgs yet.</p>
                <p className="mt-2 text-ink-2">
                  Create one on your <Link href="/me" className="font-semibold text-ink underline">account page</Link> and share the invite code.
                </p>
              </div>
            </div>
          </>
        ) : (
          <div className="sticker overflow-hidden">
            {sponsor && <SponsorRow s={sponsor} />}
            <ol className="divide-y-2 divide-line">
              {res.data.map((o) => (
                <li key={o.slug} className="grid grid-cols-[2.75rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-3.5 md:grid-cols-[4rem_minmax(0,1fr)_9.5rem_9rem_6.5rem] md:gap-4 md:px-5">
                  <span className="row-span-2 md:row-span-1">
                    {o.rank <= 3 ? (
                      <span className={`display inline-flex h-9 w-9 items-center justify-center rounded-full border-[2.5px] border-edge text-lg text-on-gold ${MEDAL[o.rank - 1]}`}>
                        {o.rank}
                      </span>
                    ) : (
                      <span className="display inline-block w-9 text-center text-lg text-muted">{o.rank}</span>
                    )}
                  </span>
                  <Link href={`/orgs/${o.slug}`} className="truncate font-semibold no-underline hover:underline">
                    {o.name}
                  </Link>
                  <span className="display text-right text-2xl leading-none md:text-[1.7rem]">{formatUsd(o.api_equiv_usd)}</span>
                  <span className="num col-start-2 text-xs text-ink-2 md:col-start-auto md:text-right md:text-sm">
                    {formatTokens(o.tokens_total)} tokens
                  </span>
                  <span className="col-start-3 text-right text-xs text-ink-2 md:col-start-auto md:text-sm">
                    {o.member_count} {o.member_count === 1 ? "member" : "members"}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        )}
        {res.configured && !sponsor && <SponsorThisSpot className="mt-3" />}
      </div>
    </div>
  );
}
