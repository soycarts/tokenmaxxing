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
  for (let offset = 0; offset < MAX_PROFILES; offset += PAGE_SIZE) {
    const { data, error } = await client
      .from("profiles")
      .select("handle, created_at")
      .eq("public", true)
      .order("handle")
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) {
      console.error("[sitemap]", error.message);
      break;
    }
    const rows = data ?? [];
    for (const p of rows) {
      const lastModified = p.created_at ? new Date(p.created_at) : undefined;
      out.push({
        url: `${base}/u/${p.handle}`,
        changeFrequency: "daily",
        ...(lastModified && !Number.isNaN(lastModified.getTime()) ? { lastModified } : {}),
      });
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return out;
}
