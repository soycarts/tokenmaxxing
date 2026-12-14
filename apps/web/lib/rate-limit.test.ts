import { describe, expect, it } from "vitest";
import { clientIp, createRateLimiter } from "./rate-limit";

describe("createRateLimiter", () => {
  it("enforces fixed-window limits and resets after windowMs", () => {
    const check = createRateLimiter(2, 60_000);
    expect(check("a", 0)).toEqual({ ok: true, retryAfterS: 0 });
    expect(check("a", 1000)).toEqual({ ok: true, retryAfterS: 0 });
    const blocked = check("a", 2000);
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterS).toBe(58);
    expect(check("a", 60_000)).toEqual({ ok: true, retryAfterS: 0 });
  });

  it("enforces limits on existing keys at capacity and evicts oldest only for new keys", () => {
    const check = createRateLimiter(1, 60_000, 3);
    expect(check("k1", 0).ok).toBe(true);
    expect(check("k2", 1).ok).toBe(true);
    expect(check("k3", 2).ok).toBe(true);
    // Existing oldest key k1 must still be limited when map is at capacity
    expect(check("k1", 3).ok).toBe(false);
    // Adding a new distinct key k4 evicts k1 so map size stays bounded
    expect(check("k4", 4).ok).toBe(true);
    expect(check("k1", 5).ok).toBe(true);
  });
});

describe("clientIp", () => {
  it("prefers x-vercel-forwarded-for, then x-real-ip, then non-empty x-forwarded-for", () => {
    expect(clientIp(new Headers({ "x-vercel-forwarded-for": "1.2.3.4, 5.6.7.8", "x-forwarded-for": "9.9.9.9" }))).toBe("1.2.3.4");
    expect(clientIp(new Headers({ "x-real-ip": "2.3.4.5", "x-forwarded-for": "9.9.9.9" }))).toBe("2.3.4.5");
    expect(clientIp(new Headers({ "x-forwarded-for": ", 3.4.5.6, 7.8.9.0" }))).toBe("3.4.5.6");
    expect(clientIp(new Headers())).toBe("unknown");
  });
});
