import { parseCardTheme } from "@/lib/card";
import { cardResponse, IMAGE_CACHE } from "@/lib/card-response";
import { EMBED_CSP, embedHtml } from "@/lib/embed";
import { siteUrl } from "@/lib/env";
import { safeDecode } from "@/lib/http";
import { HANDLE_RE, parsePeriod } from "@/lib/periods";

/**
 * GET /embed/{handle}?period=week|month|quarter|all&theme=light|dark|auto: the md card as a page for
 * an <iframe>. Framable from anywhere (frame-ancestors *; no X-Frame-Options).
 */
export async function GET(request: Request, ctx: { params: Promise<{ handle: string }> }) {
  const decoded = safeDecode((await ctx.params).handle);
  const handle = decoded ? decoded.toLowerCase() : "";
  const url = new URL(request.url);
  const { svg, cacheable } = await cardResponse(handle, parsePeriod(url.searchParams.get("period"), "month"), "md", parseCardTheme(url.searchParams.get("theme")));
  const href = HANDLE_RE.test(handle) ? `${siteUrl()}/u/${encodeURIComponent(handle)}` : siteUrl();
  const title = HANDLE_RE.test(handle) ? `@${handle} on tokenmaxxing` : "tokenmaxxing";
  const html = embedHtml({ svg, href, title });
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": cacheable ? IMAGE_CACHE : "no-store",
      "Content-Security-Policy": EMBED_CSP,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
    },
  });
}
