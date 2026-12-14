import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/env";
import { createAnonClient } from "@/lib/supabase/server";

export const revalidate = 3600;

const PAGES = ["/", "/leaderboard", "/leaderboard/orgs", "/setup", "/sponsors", "/privacy", "/terms"];
const PAGE_SIZE = 1000;
const MAX_PROFILES = 10000;

/** Public pages, plus every public profile (RLS returns only those to the anon key). */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = siteUrl();
  const out: MetadataRoute.Sitemap = PAGES.map((p) => ({ url: `${base}${p === "/" ? "" : p}`, changeFrequency: p.startsWith("/leaderboard") ? "hourly" : "weekly" }));
  const client = createAnonClient();
  if (!client) return out;
  let lastHandle: string | null = null;
  for (let fetched = 0; fetched < MAX_PROFILES; fetched += PAGE_SIZE) {
    let query = client.from("profiles").select("handle").eq("public", true).order("handle").limit(PAGE_SIZE);
    if (lastHandle !== null) query = query.gt("handle", lastHandle);
    const { data, error } = await query;
    if (error) {
      console.error("[sitemap]", error.message);
      break;
    }
    const rows = data ?? [];
    for (const p of rows) {
      out.push({ url: `${base}/u/${p.handle}`, changeFrequency: "daily" });
    }
    if (rows.length < PAGE_SIZE) break;
    lastHandle = rows[rows.length - 1].handle;
  }
  return out;
}
