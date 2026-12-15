import type { SupabaseClient } from "@supabase/supabase-js";
import { json } from "@/lib/http";
import { validatePush } from "@/lib/push";
import { clientIp, createRateLimiter } from "@/lib/rate-limit";
import { createAdminClient } from "@/lib/supabase/admin";
import { bearerToken, hashApiToken } from "@/lib/tokens";

export const maxDuration = 30;

const MAX_BODY_BYTES = 4 * 1024 * 1024; // 5000 rows at ~300 bytes each, with room to spare
const CHUNK = 1000;
/**
 * Upload limits, per hour rather than per minute. A CLI resending a device's whole history sends
 * 500-row batches back to back, and CLI 0.1.2 does not retry a 429, so a full resend has to fit
 * inside one window however fast the requests complete. Rows are keyed by hour, source and model,
 * so even every hour since the coding CLIs appeared (about 16,000) at 15 rows each is 240,000 rows,
 * 480 requests: a device gets twice that. A shared address gets three devices' worth.
 */
const PUSH_WINDOW_MS = 60 * 60 * 1000;
const limitIp = createRateLimiter(3000, PUSH_WINDOW_MS);
const limitToken = createRateLimiter(1000, PUSH_WINDOW_MS);

async function readLimitedText(request: Request, maxBytes: number): Promise<string | null> {
  if (!request.body) {
    const text = await request.text();
    return Buffer.byteLength(text, "utf8") > maxBytes ? null : text;
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder("utf-8").decode(merged);
}

/**
 * POST /api/v1/push. Bearer device token → (user, device). Body
 * `{ v:1, deviceId, granularity?: "hour"|"day"|"week", replaceDevice?: true, rows }`.
 * Valid rows are upserted on (device_id, ts, source, model), replacing that period's totals.
 * With `replaceDevice: true` every row the device already has is deleted first, in the same
 * transaction as the insert (the `replace_device_buckets` RPC), so switching granularity never
 * double counts. The CLI sets it on the first batch of a push only.
 * 200 always once authenticated and parsed; `rejected` lists rows that failed validation (the rest are written).
 * The device comes from the token; the body's deviceId is the CLI's local id and is only
 * validated, never trusted for authorisation.
 */
export async function POST(request: Request) {
  const ipGate = limitIp(clientIp(request.headers));
  if (!ipGate.ok) return json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": String(ipGate.retryAfterS) } });

  const token = bearerToken(request.headers.get("authorization"));
  if (!token) return json({ error: "missing_token" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });

  const tokenHash = hashApiToken(token);
  const tokGate = limitToken(tokenHash);
  if (!tokGate.ok) return json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": String(tokGate.retryAfterS) } });

  const admin = createAdminClient();
  if (!admin) return json({ error: "not_configured" }, { status: 503 });

  const { data: auth, error: authError } = await admin
    .from("api_tokens")
    .select("token_hash, user_id, device_id")
    .eq("token_hash", tokenHash)
    .maybeSingle();
  if (authError) {
    console.error("[push auth]", authError.message);
    return json({ error: "server_error" }, { status: 500 });
  }
  if (!auth) return json({ error: "invalid_token" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });

  const rawLen = request.headers.get("content-length");
  if (rawLen !== null) {
    const length = Number(rawLen);
    if (!Number.isFinite(length) || length < 0) return json({ error: "invalid_content_length" }, { status: 400 });
    if (length > MAX_BODY_BYTES) return json({ error: "body_too_large" }, { status: 413 });
  }

  let body: unknown;
  try {
    const text = await readLimitedText(request, MAX_BODY_BYTES);
    if (text === null) return json({ error: "body_too_large" }, { status: 413 });
    body = JSON.parse(text);
  } catch {
    return json({ error: "invalid_json" }, { status: 400 });
  }

  const result = validatePush(body);
  if (!result.ok) return json({ error: result.error, issues: result.issues }, { status: 400 });

  if (result.replaceDevice) {
    // Do not wipe a device's history when every row in the batch was rejected; return 422 so the
    // CLI aborts without advancing lastPushedGranularity or sending follow-up batches.
    if (result.rows.length === 0 && result.rejected.length > 0) {
      return json({ error: "replace_rejected", accepted: 0, rejected: result.rejected, replaced: false }, { status: 422 });
    }
    // One statement, one transaction: delete the device's rows, insert this batch.
    const { data: written, error } = await admin.rpc("replace_device_buckets", {
      p_device: auth.device_id,
      p_rows: result.rows,
    });
    if (error) {
      console.error("[push replace]", error.message);
      return json({ error: "server_error", accepted: 0 }, { status: 500 });
    }
    await touch(admin, auth);
    return json({ accepted: typeof written === "number" ? written : result.rows.length, rejected: result.rejected, replaced: true }, { status: 200 });
  }

  const rows = result.rows.map((r) => ({ ...r, user_id: auth.user_id, device_id: auth.device_id }));
  for (let i = 0; i < rows.length; i += CHUNK) {
    const { error } = await admin.from("buckets").upsert(rows.slice(i, i + CHUNK), { onConflict: "device_id,ts,source,model" });
    if (error) {
      console.error("[push upsert]", error.message);
      if (i > 0) await touch(admin, auth);
      return json({ error: "server_error", accepted: i }, { status: 500 });
    }
  }

  await touch(admin, auth);
  return json({ accepted: rows.length, rejected: result.rejected }, { status: 200 });
}

async function touch(admin: SupabaseClient, auth: { token_hash: string; device_id: string }) {
  const now = new Date().toISOString();
  await Promise.all([
    admin.from("devices").update({ last_push_at: now }).eq("id", auth.device_id),
    admin.from("api_tokens").update({ last_used_at: now }).eq("token_hash", auth.token_hash),
  ]);
}
