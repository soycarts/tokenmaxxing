import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let signOutCalls = 0;

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      signOut: async () => {
        signOutCalls++;
      },
    },
  }),
}));

const { POST } = await import("./route");

const prevVercel = process.env.VERCEL;
const prevSiteUrl = process.env.NEXT_PUBLIC_SITE_URL;

beforeEach(() => {
  signOutCalls = 0;
  delete process.env.VERCEL;
  process.env.NEXT_PUBLIC_SITE_URL = "https://tokenmaxxing.fyi";
});

afterEach(() => {
  if (prevVercel === undefined) delete process.env.VERCEL;
  else process.env.VERCEL = prevVercel;
  if (prevSiteUrl === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
  else process.env.NEXT_PUBLIC_SITE_URL = prevSiteUrl;
});

describe("POST /auth/signout", () => {
  it("signs out and redirects to relative root for same-origin requests", async () => {
    const req = new Request("http://localhost:3000/auth/signout", {
      method: "POST",
      headers: { origin: "http://localhost:3000", "sec-fetch-site": "same-origin" },
    });
    const res = await POST(req);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/");
    expect(signOutCalls).toBe(1);
  });

  it("allows configured canonical site origin behind reverse proxies", async () => {
    const req = new Request("http://127.0.0.1:3000/auth/signout", {
      method: "POST",
      headers: { origin: "https://tokenmaxxing.fyi", "sec-fetch-site": "same-origin" },
    });
    const res = await POST(req);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/");
    expect(signOutCalls).toBe(1);
  });

  it("ignores untrusted x-forwarded-host outside Vercel", async () => {
    const req = new Request("http://localhost:3000/auth/signout", {
      method: "POST",
      headers: {
        origin: "https://other.example",
        "x-forwarded-host": "other.example",
        "x-forwarded-proto": "https",
      },
    });
    const res = await POST(req);
    expect(res.status).toBe(403);
    expect(signOutCalls).toBe(0);
  });

  it("allows valid x-forwarded-host on Vercel and rejects malformed host values", async () => {
    process.env.VERCEL = "1";
    const okReq = new Request("http://localhost:3000/auth/signout", {
      method: "POST",
      headers: {
        origin: "https://preview.vercel.app",
        "x-forwarded-host": "preview.vercel.app",
        "x-forwarded-proto": "https",
      },
    });
    const okRes = await POST(okReq);
    expect(okRes.status).toBe(303);
    expect(okRes.headers.get("location")).toBe("/");

    const badReq = new Request("http://localhost:3000/auth/signout", {
      method: "POST",
      headers: {
        origin: "https://other.example",
        "x-forwarded-host": "tokenmaxxing.fyi@other.example/x",
        "x-forwarded-proto": "https",
      },
    });
    const badRes = await POST(badReq);
    expect(badRes.status).toBe(403);
    expect(signOutCalls).toBe(1);
  });

  it("rejects cross-site Sec-Fetch-Site requests", async () => {
    const req = new Request("http://localhost:3000/auth/signout", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site" },
    });
    const res = await POST(req);
    expect(res.status).toBe(403);
    expect(signOutCalls).toBe(0);
  });
});
