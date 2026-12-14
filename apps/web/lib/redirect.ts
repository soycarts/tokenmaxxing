/** Only same-site relative paths are allowed as post-login destinations (no open redirect). */
export function safeNext(raw: unknown, fallback = "/me"): string {
  if (typeof raw !== "string") return fallback;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return fallback;
  if (/[\u0000-\u001f\u007f]/.test(raw)) return fallback;
  try {
    if (new URL(raw, "https://x.invalid").origin !== "https://x.invalid") return fallback;
  } catch {
    return fallback;
  }
  return raw;
}
