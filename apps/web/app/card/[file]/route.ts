import { parseCardSize, parseCardTheme } from "@/lib/card";
import { cardResponse, IMAGE_CACHE } from "@/lib/card-response";
import { safeDecode } from "@/lib/http";
import { parsePeriod } from "@/lib/periods";

/** GET /card/{handle}.svg?period=week|month|quarter|all&theme=light|dark|auto&size=sm|md */
export async function GET(request: Request, ctx: { params: Promise<{ file: string }> }) {
  const { file } = await ctx.params;
  if (!file.endsWith(".svg")) return new Response("Not found", { status: 404 });
  const decoded = safeDecode(file.slice(0, -4));
  const handle = decoded ? decoded.toLowerCase() : "";
  const url = new URL(request.url);
  const { svg, cacheable } = await cardResponse(
    handle,
    parsePeriod(url.searchParams.get("period"), "month"),
    parseCardSize(url.searchParams.get("size")),
    parseCardTheme(url.searchParams.get("theme")),
  );
  return new Response(svg, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": cacheable ? IMAGE_CACHE : "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
