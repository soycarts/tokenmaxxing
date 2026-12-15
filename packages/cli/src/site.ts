import {
  DEFAULT_SITE, GRANULARITY_ADVERB, invalidConfiguredGranularity, isGranularity, loadConfig, saveConfig, siteUrl,
  type Config, type Granularity,
} from './config.js';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { loadCursors } from './cursors.js';
import { cleanRow, loadBuckets, sortRows } from './store.js';
import type { Bucket } from './types.js';
import { tmxHome } from './paths.js';
import { join } from 'node:path';

// Keep each request to one server-side upsert chunk. Large backfills otherwise hold the
// serverless request open long enough to time out even when the payload is under its size cap.
export const PUSH_BATCH = 500;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0, 1
const MAX_TRANSIENT_ERRORS = 3;

// A busy site (HTTP 429) is waited out within bounds, then the push stops and the next run
// continues from the last acknowledged batch.
export const BUSY_RETRIES_PER_BATCH = 5;
export const BUSY_WAIT_DEFAULT_MS = 30_000;
export const BUSY_WAIT_MIN_MS = 1_000;
export const BUSY_WAIT_MAX_MS = 60_000;
export const BUSY_WAIT_TOTAL_MS = 10 * 60_000;
/** Scheduled runs stay well inside their shortest 30-minute interval. */
export const BUSY_WAIT_TOTAL_AUTO_MS = 2 * 60_000;

/**
 * How long to wait on a 429: the site's Retry-After in seconds, at least 1s and at most 60s.
 * A missing, negative or non-numeric value waits 30s.
 */
export function busyWaitMs(header: string | null): number {
  const s = header?.trim();
  if (!s || !/^\d+(?:\.\d+)?$/.test(s)) return BUSY_WAIT_DEFAULT_MS;
  return Math.min(Math.max(Number(s) * 1000, BUSY_WAIT_MIN_MS), BUSY_WAIT_MAX_MS);
}

const PERIOD_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:00:00Z$/;

export function linkCode(): string {
  const bytes = randomBytes(8);
  let s = '';
  for (const b of bytes) s += ALPHABET[b % ALPHABET.length];
  return s;
}

function retryAfterMs(header: string | null, fallbackMs: number, minWaitMs: number): number {
  const s = header?.trim();
  if (!s) return fallbackMs;
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const secs = Number(s);
    if (Number.isFinite(secs)) return Math.min(Math.max(secs * 1000, minWaitMs), 60_000);
  }
  const dateMs = Date.parse(s);
  if (Number.isFinite(dateMs)) return Math.min(Math.max(dateMs - Date.now(), minWaitMs), 60_000);
  return fallbackMs;
}

function describeNetError(e: unknown, url: string): string {
  const err = e as any;
  const code = err?.cause?.code ?? err?.code;
  if (code === 'ECONNREFUSED') return `could not connect to ${url} (connection refused). Is the site running? Use --site to point elsewhere.`;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `could not resolve ${new URL(url).host}. Check your network or use --site.`;
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return `request to ${url} timed out.`;
  return `request to ${url} failed: ${err?.cause?.message ?? err?.message ?? String(e)}`;
}

export class SiteError extends Error {}

function acquirePushLock(): (() => void) {
  mkdirSync(tmxHome(), { recursive: true, mode: 0o700 });
  const path = join(tmxHome(), 'push.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, 'wx', 0o600);
      writeSync(fd, String(process.pid)); closeSync(fd);
      return () => rmSync(path, { force: true });
    } catch (e: any) {
      if (e?.code !== 'EEXIST') throw e;
      let owner = 0;
      try { owner = Number(readFileSync(path, 'utf8')); } catch { /* raced removal */ }
      if (owner > 0) {
        try { process.kill(owner, 0); } catch (err: any) {
          if (err?.code === 'ESRCH') { rmSync(path, { force: true }); continue; }
        }
      }
      throw new SiteError('Another upload is running. Try again after it finishes.');
    }
  }
  throw new SiteError('Could not acquire upload lock.');
}

export function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function checkedPushSite(raw: string): string {
  let u: URL;
  try { u = new URL(raw); } catch { throw new SiteError('Invalid site URL.'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if ((u.protocol !== 'https:' && !(loopback && u.protocol === 'http:')) || u.username || u.password || u.search || u.hash || u.pathname !== '/') {
    throw new SiteError('Push site must be an HTTPS origin (HTTP is allowed only for loopback development).');
  }
  return u.origin;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface LinkOptions {
  site?: string;
  intervalMs?: number;
  timeoutMs?: number;
  log?: (s: string) => void;
  fetch?: typeof globalThis.fetch;
}

/** Print the sign-in URL, poll the site until it hands back { token, handle }, store both. */
export async function link(cfg: Config, opts: LinkOptions = {}): Promise<{ handle?: string }> {
  const log = opts.log ?? console.log;
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const site = checkedPushSite(siteUrl(cfg, opts.site));
  const envPoll = process.env.TOKENMAXXING_POLL_MS;
  const parsedEnv = envPoll !== undefined && envPoll.trim() !== '' ? Number(envPoll) : NaN;
  const optInterval = opts.intervalMs !== undefined && Number.isFinite(opts.intervalMs) && opts.intervalMs > 0 ? opts.intervalMs : undefined;
  const baseInterval = optInterval ?? (Number.isFinite(parsedEnv) && parsedEnv > 0 ? parsedEnv : 3000);
  const interval = Math.max(10, baseInterval);
  const timeout = opts.timeoutMs ?? 5 * 60 * 1000;
  const code = linkCode();
  log(`Open ${site}/link?code=${code} and sign in`);
  log(`Waiting for the site to confirm (polling ${site}/api/v1/link/${code} every ${Math.max(1, Math.round(interval / 1000))}s, up to ${Math.max(1, Math.round(timeout / 60000))} min)…`);
  const deadline = Date.now() + timeout;
  const url = `${site}/api/v1/link/${code}`;
  let transientErrors = 0;
  while (Date.now() < deadline) {
    let res: Response;
    try {
      res = await fetchFn(url, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15000) });
    } catch (e) {
      const err = e as any;
      const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      if (isTimeout && ++transientErrors <= MAX_TRANSIENT_ERRORS && Date.now() + interval < deadline) {
        await sleep(interval);
        continue;
      }
      throw new SiteError(describeNetError(e, url));
    }
    if (res.status === 404) {
      throw new SiteError(
        `${site} has no link endpoint yet (GET /api/v1/link/{code} returned 404). The site may not be live; nothing was stored.`,
      );
    }
    if (res.status === 429) {
      const wait = retryAfterMs(res.headers.get('retry-after'), Math.min(interval * 2, 15_000), interval);
      if (Date.now() + wait >= deadline) break;
      await sleep(wait);
      continue;
    }
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      if (++transientErrors <= MAX_TRANSIENT_ERRORS && Date.now() + interval < deadline) {
        await sleep(interval);
        continue;
      }
      throw new SiteError(`${url} returned HTTP ${res.status}.`);
    }
    transientErrors = 0;
    if (res.ok && res.status !== 202 && res.status !== 204) {
      let body: any = null;
      try {
        body = await res.json();
      } catch {
        /* not json yet */
      }
      if (body && typeof body.token === 'string' && body.token) {
        delete cfg.site.autoPush;
        cfg.site = { ...cfg.site, url: site, token: body.token, handle: typeof body.handle === 'string' ? body.handle : undefined };
        saveConfig(cfg);
        log(`Linked${cfg.site.handle ? ` as @${cfg.site.handle}` : ''}. Run \`tokenmaxxing push\` to publish your buckets.`);
        return { handle: cfg.site.handle };
      }
    } else if (!res.ok) {
      throw new SiteError(`${url} returned HTTP ${res.status}.`);
    }
    if (Date.now() + interval >= deadline) break;
    await sleep(interval);
  }
  throw new SiteError('Timed out waiting for sign-in (5 min). Run `tokenmaxxing link` again.');
}

export interface PushPlan {
  rows: Bucket[];
  batches: Bucket[][];
  from?: string;
  to?: string;
  /** Latest local hourly ts covered by the plan; becomes the next high-water mark. */
  maxHourlyTs?: string;
  granularity: Granularity;
}

/** Start of the period containing an hourly ts: the hour itself, 00:00 UTC, or Monday 00:00 UTC. */
export function periodStart(ts: string, g: Granularity): string {
  if (g === 'hour') return ts;
  const d = new Date(ts);
  d.setUTCHours(0, 0, 0, 0);
  if (g === 'week') d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().replace('.000Z', 'Z');
}

/** Sum hourly rows into one row per (period, source, model). Hour is the identity. */
export function foldRows(rows: Bucket[], g: Granularity): Bucket[] {
  if (g === 'hour') return rows;
  const out = new Map<string, Bucket>();
  for (const r of rows) {
    const ts = periodStart(r.ts, g);
    const k = `${ts}|${r.source}|${r.model}`;
    const cur = out.get(k);
    if (!cur) {
      out.set(k, { ...r, ts });
      continue;
    }
    for (const f of ['input', 'cache_read', 'cache_write_5m', 'cache_write_1h', 'output', 'reasoning', 'requests', 'conversations'] as const) {
      cur[f] += r[f];
    }
  }
  return sortRows([...out.values()]);
}

/**
 * Rows to send: the current (last-per-key) row for every hour at or after lastPushedTs, folded to
 * the chosen granularity. The whole period containing lastPushedTs is resent so a partial day or
 * week is replaced by its complete total on the next push.
 */
export function planPush(all: Iterable<Bucket>, lastPushedTs?: string, granularity: Granularity = 'hour'): PushPlan {
  const floor = lastPushedTs ? periodStart(lastPushedTs, granularity) : undefined;
  const hourly = sortRows([...all].filter((r) => r.source !== 'cursor' && (!floor || r.ts >= floor))).map(cleanRow);
  const rows = foldRows(hourly, granularity);
  const batches: Bucket[][] = [];
  for (let i = 0; i < rows.length; i += PUSH_BATCH) batches.push(rows.slice(i, i + PUSH_BATCH));
  return { rows, batches, from: rows[0]?.ts, to: rows.at(-1)?.ts, maxHourlyTs: hourly.at(-1)?.ts, granularity };
}

export interface PushOptions {
  /** Resend every row, ignoring the high-water mark. */
  all?: boolean;
  /** Override config.site.granularity for this push (and store it). */
  granularity?: Granularity;
  site?: string;
  dryRun?: boolean;
  log?: (s: string) => void;
  /** Require the recorded unattended approval throughout the upload. */
  auto?: boolean;
  fetch?: typeof globalThis.fetch;
  sleep?: (ms: number) => Promise<void>;
}

export async function push(cfg: Config, opts: PushOptions = {}): Promise<number> {
  const log = opts.log ?? console.log;
  const fetchFn = opts.fetch ?? globalThis.fetch;
  const sleepFn = opts.sleep ?? sleep;
  let site = checkedPushSite(siteUrl(cfg, opts.site));
  if (!cfg.site.token && !opts.dryRun) {
    throw new SiteError('Not linked. Run `tokenmaxxing link` first.');
  }
  const unlock = opts.dryRun ? undefined : acquirePushLock();
  try {
  // Adding a source may introduce older hours. Wait for a sync that used that exact source
  // configuration, then upsert the full local history without deleting existing site rows.
  if (!opts.dryRun) {
    cfg = loadConfig();
    if (!cfg.site.token) throw new SiteError('Not linked. Run `tokenmaxxing link` first.');
    site = checkedPushSite(siteUrl(cfg, opts.site));
  }
  const sourceBackfill = cfg.site.pendingSourceBackfillRevision;
  if (sourceBackfill && (loadCursors().sourceRevision ?? 0) < sourceBackfill)
    throw new SiteError('A new source root needs a completed sync before upload. Run `tokenmaxxing sync` and retry.');
  const sourceRevision = cfg.sourceRevision ?? 0;
  if (!opts.granularity || opts.auto) {
    const bad = invalidConfiguredGranularity(cfg) ??
      (cfg.site.granularity !== undefined && !isGranularity(cfg.site.granularity) ? String(cfg.site.granularity) : undefined);
    if (bad !== undefined) {
      throw new SiteError(`Invalid site.granularity "${bad}" in config.json. Run \`tokenmaxxing granularity set hour|day|week\` or pass --granularity.`);
    }
  }
  const granularity: Granularity = opts.granularity ?? cfg.site.granularity ?? 'hour';
  let configuredSite: string;
  try {
    configuredSite = checkedPushSite(cfg.site.url || DEFAULT_SITE);
  } catch {
    configuredSite = (cfg.site.url || DEFAULT_SITE).trim().replace(/\/+$/, '');
  }
  const sameSite = site === configuredSite;
  const { rows } = await loadBuckets();
  if (!opts.dryRun && (loadConfig().sourceRevision ?? 0) !== sourceRevision)
    throw new SiteError('Source roots changed during upload planning. Retry after `tokenmaxxing sync`.');
  // Changing granularity (or --all, or pushing to an ad-hoc site) replaces everything the site holds for this device.
  const replace = Boolean(opts.all || !sameSite || cfg.site.replacePending || (cfg.site.lastPushedGranularity ?? 'hour') !== granularity);
  // An interrupted replacement or backfill of the same kind, site and token continues from its last
  // acknowledged batch. The replacement's delete already happened, so it is not sent again. --all starts over.
  const p = cfg.site.pushProgress;
  const resumeFrom = !opts.all && sameSite && (replace || sourceBackfill) && cfg.site.token && p
    && typeof p.ts === 'string' && PERIOD_TS.test(p.ts) && p.granularity === granularity && p.replace === replace
    && (p.sourceRevision ?? 0) === (sourceBackfill ?? 0) && p.url === site && p.tokenHash === tokenHash(cfg.site.token)
    ? p.ts : undefined;
  const replaceFirst = replace && !resumeFrom;
  const plan = planPush(rows.values(), resumeFrom ?? (replace || sourceBackfill ? undefined : cfg.site.lastPushedTs), granularity);
  let earliestRejected: string | undefined;
  if (!plan.rows.length) {
    if (!opts.dryRun && sameSite && opts.granularity && opts.granularity !== cfg.site.granularity) {
      cfg.site.granularity = opts.granularity;
      saveConfig(cfg);
    }
    log('Nothing to push.');
    return 0;
  }
  const url = `${site}/api/v1/push`;
  log(`${opts.dryRun ? 'Would send' : 'Sending'} ${plan.rows.length} bucket row${plan.rows.length === 1 ? '' : 's'} (${plan.from} → ${plan.to}) in ${plan.batches.length} request${plan.batches.length === 1 ? '' : 's'} to POST ${url}`);
  log(`Granularity: ${granularity}${granularity === 'hour' ? '' : ' (rows are ' + GRANULARITY_ADVERB[granularity] + ' totals; the site never sees your hours)'}${replace ? ' — replacing every row the site holds for this device' : ''}.`);
  if (resumeFrom) log(`Continuing an interrupted upload from ${resumeFrom}; earlier rows were already acknowledged.`);
  log(`Each request body is exactly: { "v": 1, "deviceId": "${cfg.deviceId}", "granularity": "${granularity}"${replaceFirst ? ', "replaceDevice": true (first request only)' : ''}, "rows": [ …up to ${PUSH_BATCH} rows… ] }`);
  log(`Row fields: v, ts, source, model, input, cache_read, cache_write_5m, cache_write_1h, output, reasoning, requests, conversations. No paths, projects or prompts.`);
  log(`First row: ${JSON.stringify(plan.rows[0])}`);
  if (opts.dryRun) {
    plan.batches.forEach((b, i) => log(JSON.stringify({ v: 1, deviceId: cfg.deviceId, granularity, ...(replaceFirst && i === 0 ? { replaceDevice: true } : {}), rows: b })));
    return 0;
  }
  const identity = tokenHash(cfg.site.token!);
  const checkCurrent = (): Config => {
    const current = loadConfig();
    if (!current.site.token || tokenHash(current.site.token) !== identity || checkedPushSite(current.site.url) !== checkedPushSite(cfg.site.url))
      throw new SiteError('Linked site or account changed during push. Upload stopped.');
    if (opts.auto) {
      const a = current.site.autoPush;
      if (process.env.TOKENMAXXING_SITE || !a || a.url !== site || a.tokenHash !== identity || a.granularity !== granularity || (current.site.granularity ?? 'hour') !== granularity)
        throw new SiteError('Automatic upload approval changed during push. Upload stopped.');
    }
    return current;
  };
  checkCurrent();
  if (sameSite && (replace || sourceBackfill)) {
    const current = checkCurrent();
    if (replace) current.site.replacePending = true;
    if (!resumeFrom) delete current.site.pushProgress;
    saveConfig(current);
  }
  log('(run `tokenmaxxing push --dry-run` to print every row without sending)');
  let sent = 0;
  let busyWaited = 0;
  // Progress is resumable only while every batch so far was acknowledged with no row rejected.
  let resumable = true;
  for (const [bi, batch] of plan.batches.entries()) {
    const requestBody = JSON.stringify({ v: 1, deviceId: cfg.deviceId, granularity, ...(replaceFirst && bi === 0 ? { replaceDevice: true } : {}), rows: batch });
    let res: Response;
    for (let busy = 0; ; busy++) {
      checkCurrent();
      try {
        res = await fetchFn(url, {
          method: 'POST',
          redirect: 'error',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.site.token}` },
          body: requestBody,
          signal: AbortSignal.timeout(60000),
        });
      } catch (e) {
        throw new SiteError(describeNetError(e, url));
      }
      if (res.status !== 429) break;
      const wait = busyWaitMs(res.headers.get('retry-after'));
      if (busy >= BUSY_RETRIES_PER_BATCH || busyWaited + wait > (opts.auto ? BUSY_WAIT_TOTAL_AUTO_MS : BUSY_WAIT_TOTAL_MS)) {
        throw new SiteError(`The site is busy (HTTP 429). Upload stopped after ${sent} rows; ${opts.auto ? 'the next scheduled run continues it' : 'run `tokenmaxxing push` later to continue'}.`);
      }
      busyWaited += wait;
      log(`The site is busy; sending this batch again in ${Math.ceil(wait / 1000)}s.`);
      await sleepFn(wait);
    }
    if (res.status === 404) throw new SiteError(`${site} has no push endpoint yet (POST /api/v1/push returned 404). The site may not be live.`);
    if (res.status === 401 || res.status === 403) throw new SiteError(`${site} rejected the token (HTTP ${res.status}). Run \`tokenmaxxing link\` again.`);
    if (!res.ok) throw new SiteError(`${url} returned HTTP ${res.status}.`);
    let body: any = null;
    try {
      body = await res.json();
    } catch {
      /* no body */
    }
    const ackValid = body && Number.isInteger(body.accepted) && body.accepted >= 0 && body.accepted <= batch.length
      && Array.isArray(body.rejected) && body.accepted + body.rejected.length === batch.length
      && body.rejected.every((r: any) => Number.isInteger(r?.index) && r.index >= 0 && r.index < batch.length)
      && new Set(body.rejected.map((r: any) => r.index)).size === body.rejected.length;
    if ((opts.auto || sourceBackfill) && !ackValid)
      throw new SiteError('Upload received an invalid acknowledgement. It will retry on the next run.');
    const rejected: Array<{ index?: number }> = Array.isArray(body?.rejected) ? body.rejected : [];
    if (opts.auto && rejected.length) throw new SiteError(`Scheduled upload rejected ${rejected.length} rows. It will retry on the next run.`);
    if (rejected.length) {
      log(`Site rejected ${rejected.length} of ${batch.length} rows in this batch (kept the rest):`);
      for (const r of rejected.slice(0, 5)) log(`  ${JSON.stringify(r)}`);
      if (rejected.length > 5) log(`  …and ${rejected.length - 5} more`);
      for (const r of rejected) {
        const row = typeof r.index === 'number' ? batch[r.index] : undefined;
        if (row && (!earliestRejected || row.ts < earliestRejected)) earliestRejected = row.ts;
      }
    }
    sent += batch.length - rejected.length;
    if (rejected.length || !ackValid) resumable = false;
    if (sameSite) {
      // Never advance the high-water mark past a rejected period, so the next push retries it.
      const mark = bi === plan.batches.length - 1 ? (plan.maxHourlyTs ?? batch.at(-1)!.ts) : batch.at(-1)!.ts;
      const current = checkCurrent();
      if (opts.granularity) current.site.granularity = opts.granularity;
      current.site.lastPushedTs = earliestRejected && earliestRejected < mark ? earliestRejected : mark;
      if (replace || sourceBackfill) {
        // A replacement or backfill with a rejected row stays pending and is sent whole next time.
        if (resumable) {
          current.site.pushProgress = {
            ts: batch.at(-1)!.ts, granularity, replace, ...(sourceBackfill ? { sourceRevision: sourceBackfill } : {}), url: site, tokenHash: identity,
          };
        } else delete current.site.pushProgress;
      }
      if (bi === plan.batches.length - 1) {
        current.site.lastPushedGranularity = granularity;
        if (!earliestRejected && rejected.length === 0) {
          delete current.site.replacePending;
          delete current.site.pushProgress;
          if (sourceBackfill && current.site.pendingSourceBackfillRevision === sourceBackfill)
            delete current.site.pendingSourceBackfillRevision;
        }
      }
      saveConfig(current);
    }
  }
  if (earliestRejected) log(`Some rows were rejected; the next push retries from ${earliestRejected}. Run \`tokenmaxxing push --all\` to resend everything.`);
  log(`Pushed ${sent} rows.`);
  return sent;
  } finally { unlock?.(); }
}
