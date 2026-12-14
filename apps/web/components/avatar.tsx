/* eslint-disable @next/next/no-img-element -- GitHub avatars are tiny and already CDN-sized */
import { safeAvatarUrl } from "@/lib/http";

export function Avatar({ src, name, size = 28 }: { src: string | null | undefined; name: string; size?: number }) {
  const initial = name.slice(0, 1).toUpperCase();
  const ring = "shrink-0 rounded-full border-2 border-edge";
  const safe = safeAvatarUrl(src);
  if (!safe) {
    return (
      <span
        aria-hidden="true"
        className={`${ring} display inline-flex items-center justify-center bg-candy-peri text-on-gold`}
        style={{ width: size, height: size, fontSize: size * 0.45 }}
      >
        {initial}
      </span>
    );
  }
  const u = new URL(safe);
  const isGitHubAvatar = u.hostname === "avatars.githubusercontent.com" || u.hostname.endsWith(".githubusercontent.com");
  if (isGitHubAvatar && !u.searchParams.has("s")) u.searchParams.set("s", String(size * 2));
  return (
    <img
      src={u.toString()}
      alt=""
      width={size}
      height={size}
      className={`${ring} bg-line`}
      style={{ width: size, height: size }}
      loading="lazy"
      referrerPolicy="no-referrer"
    />
  );
}
