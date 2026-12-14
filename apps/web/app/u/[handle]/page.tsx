import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { after } from "next/server";
import { NotConfigured } from "@/components/not-configured";
import { ProfileView } from "@/components/profile-view";
import { getProfilePage } from "@/lib/data";
import { safeDecode } from "@/lib/http";
import { HANDLE_RE, parsePeriod } from "@/lib/periods";
import { getSponsor, recordImpression } from "@/lib/sponsors-data";
import { createClient } from "@/lib/supabase/server";

type Props = {
  params: Promise<{ handle: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const decoded = safeDecode((await params).handle);
  return { title: decoded ? `@${decoded.toLowerCase()}` : "Profile" };
}

export default async function ProfileRoute({ params, searchParams }: Props) {
  const decoded = safeDecode((await params).handle);
  const handle = decoded ? decoded.toLowerCase() : "";
  const query = await searchParams;
  if (!HANDLE_RE.test(handle)) notFound();
  // Old links carried an independent ledger length. Canonicalize them so one period owns all totals.
  if (query.days === "7" || query.days === "30" || query.days === "90") {
    const legacyPeriod = query.days === "7" ? "week" : query.days === "30" ? "month" : "quarter";
    redirect(`/u/${handle}?period=${legacyPeriod}`);
  }
  const period = parsePeriod(query.period, "month");

  const supabase = await createClient();
  if (!supabase) {
    return (
      <div className="mx-auto max-w-6xl px-4 pt-10 sm:px-6 md:pt-14">
        <h1 className="display text-5xl sm:text-6xl">@{handle}</h1>
        <div className="mt-8 max-w-2xl">
          <NotConfigured what="Profiles will show up here" />
        </div>
      </div>
    );
  }

  const res = await getProfilePage(handle, period, supabase);
  if (!res.configured) notFound();
  if (res.error) throw new Error("profile_page failed");
  if (!res.data) notFound();
  const sponsor = res.data.public ? await getSponsor("profile") : null;
  if (sponsor) after(() => recordImpression(sponsor, "profile"));
  return <ProfileView p={res.data} sponsor={sponsor} />;
}
