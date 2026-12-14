/**
 * Fixed-window, in-memory rate limiter.
 *
 * Limitation (accepted for v1): on Vercel each serverless instance has its own Map, and
 * instances are recycled, so the effective limit is per instance, not global. It stops a
 * single runaway poller; it does not stop a distributed attacker. Swap for Upstash/Redis
 * if that ever matters.
 */
type Window = { start: number; count: number };

const MAX_KEYS = 10_000;

export function createRateLimiter(limit: number, windowMs: number, maxKeys = MAX_KEYS) {
  const hits = new Map<string, Window>();
  return function check(key: string, now = Date.now()): { ok: boolean; retryAfterS: number } {
    const w = hits.get(key);
    if (w) {
      if (now - w.start < windowMs) {
        w.count += 1;
        if (w.count > limit) {
          return { ok: false, retryAfterS: Math.max(1, Math.ceil((w.start + windowMs - now) / 1000)) };
        }
        return { ok: true, retryAfterS: 0 };
      }
      // Expired window: move to tail so Map iteration stays ordered by window start time.
      hits.delete(key);
      hits.set(key, { start: now, count: 1 });
      return { ok: true, retryAfterS: 0 };
    }
    if (hits.size >= maxKeys) {
      // Pop expired windows from the front in O(1) amortized time.
      while (hits.size > 0) {
        const head = hits.entries().next().value;
        if (!head || now - head[1].start < windowMs) break;
        hits.delete(head[0]);
      }
      // Still full under a burst of distinct active keys: evict oldest single entry.
      if (hits.size >= maxKeys) {
        const oldest = hits.keys().next().value;
        if (oldest !== undefined) hits.delete(oldest);
      }
    }
    hits.set(key, { start: now, count: 1 });
    return { ok: true, retryAfterS: 0 };
  };
}

export function clientIp(headers: Headers): string {
  const vercel = headers.get("x-vercel-forwarded-for");
  if (vercel) {
    const first = vercel.split(",").map((s) => s.trim()).find(Boolean);
    if (first) return first;
  }
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;
  const fwd = headers.get("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",").map((s) => s.trim()).find(Boolean);
    if (first) return first;
  }
  return "unknown";
}
