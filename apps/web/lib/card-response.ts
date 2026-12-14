import { renderCard, renderMessageCard, type CardSize, type CardTheme } from "./card";
import { cardDataFromProfile } from "./card-data";
import { getProfilePage } from "./data";
import { HANDLE_RE, type Period } from "./periods";

export const IMAGE_CACHE = "public, max-age=60, s-maxage=60, stale-while-revalidate=300";

export type CardResult = { svg: string; cacheable: boolean };

/**
 * The card SVG for a handle plus whether the response may be cached publicly. Sessionless,
 * so a private profile is private here even to its owner. Transient errors and unconfigured
 * states are marked non-cacheable so outages are not pinned in CDN caches.
 */
export async function cardResponse(handle: string, period: Period, size: CardSize, theme: CardTheme): Promise<CardResult> {
  if (!HANDLE_RE.test(handle)) return { svg: renderMessageCard(null, "private", size, theme), cacheable: true };
  const res = await getProfilePage(handle, period);
  if (!res.configured) return { svg: renderMessageCard(handle, "not connected", size, theme), cacheable: false };
  if (res.error) return { svg: renderMessageCard(handle, "unavailable", size, theme), cacheable: false };
  if (!res.data || !res.data.public) return { svg: renderMessageCard(handle, "private", size, theme), cacheable: true };
  return { svg: renderCard(cardDataFromProfile(res.data), size, theme), cacheable: true };
}

export async function cardSvg(handle: string, period: Period, size: CardSize, theme: CardTheme): Promise<string> {
  return (await cardResponse(handle, period, size, theme)).svg;
}
