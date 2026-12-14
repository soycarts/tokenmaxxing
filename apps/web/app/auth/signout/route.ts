import { NextResponse } from "next/server";
import { siteUrl } from "@/lib/env";
import { createClient } from "@/lib/supabase/server";

function firstHeader(value: string | null): string {
  return value?.split(",")[0]?.trim() ?? "";
}

function parseHostOrigin(proto: string, host: string): string | null {
  if (!host || /[/@?#\\\s]/.test(host)) return null;
  try {
    const u = new URL(`${proto}://${host}`);
    if (u.username || u.password || u.pathname !== "/" || u.search || u.hash) return null;
    return u.origin;
  } catch {
    return null;
  }
}

function allowedOrigins(request: Request): Set<string> {
  const allowed = new Set<string>();
  const url = new URL(request.url);
  allowed.add(url.origin);

  try {
    allowed.add(new URL(siteUrl()).origin);
  } catch {
    // ignore misconfigured NEXT_PUBLIC_SITE_URL
  }

  const fallbackProto = url.protocol.replace(":", "");
  const forwardedProto = firstHeader(request.headers.get("x-forwarded-proto")).toLowerCase();
  const proto = forwardedProto === "http" || forwardedProto === "https" ? forwardedProto : fallbackProto;

  const host = firstHeader(request.headers.get("host"));
  const hostOrigin = parseHostOrigin(fallbackProto, host);
  if (hostOrigin) allowed.add(hostOrigin);

  if (process.env.VERCEL === "1") {
    const forwardedHost = firstHeader(request.headers.get("x-forwarded-host")) || host;
    const forwardedOrigin = parseHostOrigin(proto, forwardedHost);
    if (forwardedOrigin) allowed.add(forwardedOrigin);
  }

  return allowed;
}

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  if ((origin && !allowedOrigins(request).has(origin)) || fetchSite === "cross-site") {
    return NextResponse.json({ error: "cross_origin_forbidden" }, { status: 403 });
  }
  const supabase = await createClient();
  if (supabase) await supabase.auth.signOut();
  return new NextResponse(null, { status: 303, headers: { Location: "/" } });
}
