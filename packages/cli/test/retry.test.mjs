import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers.mjs';
import { emptyBucket } from '../dist/bucket.js';
import { defaultConfig, loadConfig, saveConfig } from '../dist/config.js';
import {
  BUSY_RETRIES_PER_BATCH, BUSY_WAIT_DEFAULT_MS, BUSY_WAIT_MAX_MS, BUSY_WAIT_MIN_MS, BUSY_WAIT_TOTAL_AUTO_MS, BUSY_WAIT_TOTAL_MS,
  busyWaitMs, periodStart, push, tokenHash,
} from '../dist/site.js';

const SITE = 'https://example.invalid';
const TOKEN = 'fixture-token';

/** A linked device holding `count` hourly rows, one model, from 2025-01-01; runs `fn` with it as home. */
async function withDevice(count, site, fn) {
  const home = tmp('tmx-retry-');
  const tmx = join(home, '.tokenmaxxing');
  mkdirSync(tmx);
  const oldHome = process.env.HOME, oldTmx = process.env.TOKENMAXXING_HOME, oldSite = process.env.TOKENMAXXING_SITE;
  process.env.HOME = home;
  process.env.TOKENMAXXING_HOME = tmx;
  delete process.env.TOKENMAXXING_SITE;
  try {
    const cfg = defaultConfig();
    cfg.site = { url: SITE, token: TOKEN, ...site };
    saveConfig(cfg);
    const rows = Array.from({ length: count }, (_, i) => ({
      ...emptyBucket(new Date(Date.UTC(2025, 0, 1) + i * 3600e3).toISOString().replace('.000Z', 'Z'), 'claude', 'test-model'),
      input: 1, requests: 1,
    }));
    writeFileSync(join(tmx, 'buckets.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    await fn(rows, tmx);
  } finally {
    for (const [k, v] of [['HOME', oldHome], ['TOKENMAXXING_HOME', oldTmx], ['TOKENMAXXING_SITE', oldSite]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
}

/** A fake site: `answer(body, n)` returns a Response, or nothing for a full acknowledgement. */
function fakeSite(answer = () => undefined) {
  const requests = [];
  const fetch = async (_url, init) => {
    const body = JSON.parse(String(init.body));
    requests.push(body);
    return answer(body, requests.length) ?? new Response(JSON.stringify({ accepted: body.rows.length, rejected: [] }), { status: 200 });
  };
  return { requests, fetch };
}
const busy = (retryAfter) => new Response('{"error":"rate_limited"}', { status: 429, headers: retryAfter === undefined ? {} : { 'retry-after': retryAfter } });
const recorder = () => { const waits = []; return { waits, sleep: async (ms) => { waits.push(ms); } }; };

test('busyWaitMs honours Retry-After in seconds within bounds and falls back on a bad value', () => {
  assert.equal(busyWaitMs('7'), 7000);
  assert.equal(busyWaitMs(' 2.5 '), 2500);
  assert.equal(busyWaitMs('0'), BUSY_WAIT_MIN_MS, 'zero waits the minimum');
  assert.equal(busyWaitMs('3600'), BUSY_WAIT_MAX_MS, 'a long wait is capped');
  assert.equal(busyWaitMs('9'.repeat(400)), BUSY_WAIT_MAX_MS, 'an absurd value is capped');
  for (const bad of [null, '', '-5', 'soon', '1e3', 'Wed, 21 Oct 2015 07:28:00 GMT']) {
    assert.equal(busyWaitMs(bad), BUSY_WAIT_DEFAULT_MS, `fallback for ${JSON.stringify(bad)}`);
  }
  assert.ok(BUSY_WAIT_DEFAULT_MS <= BUSY_WAIT_MAX_MS && BUSY_WAIT_TOTAL_AUTO_MS < 30 * 60_000);
});

test('a 429 then success sends the same batch again after Retry-After and advances', async () => {
  await withDevice(1201, {}, async (rows) => {
    const site = fakeSite((_b, n) => (n === 2 ? busy('7') : undefined));
    const { waits, sleep } = recorder();
    const logs = [];
    assert.equal(await push(loadConfig(), { log: (s) => logs.push(s), fetch: site.fetch, sleep }), 1201);
    assert.deepEqual(site.requests.map((r) => r.rows.length), [500, 500, 500, 201]);
    assert.deepEqual(site.requests[2], site.requests[1], 'the busy batch is resent unchanged');
    assert.deepEqual(waits, [7000]);
    assert.equal(loadConfig().site.lastPushedTs, rows.at(-1).ts);
    assert.ok(logs.some((l) => l.includes('busy') && l.includes('7s')));
    assert.ok(!logs.join('\n').includes(TOKEN), 'no log line carries the token');
  });
});

test('a replacement keeps its delete on the first batch when that batch is resent after a 429', async () => {
  await withDevice(3, {}, async () => {
    const site = fakeSite((_b, n) => (n === 1 ? busy('1') : undefined));
    const { sleep } = recorder();
    await push(loadConfig(), { all: true, log: () => {}, fetch: site.fetch, sleep });
    assert.deepEqual(site.requests.map((r) => r.replaceDevice), [true, true]);
    assert.equal(loadConfig().site.replacePending, undefined);
  });
});

test('a batch that stays busy stops after the per-batch retries with a plain message', async () => {
  await withDevice(10, {}, async () => {
    const site = fakeSite(() => busy('1'));
    const { waits, sleep } = recorder();
    await assert.rejects(push(loadConfig(), { log: () => {}, fetch: site.fetch, sleep }), /site is busy \(HTTP 429\)\. Upload stopped after 0 rows; run `tokenmaxxing push` later to continue/);
    assert.equal(site.requests.length, 1 + BUSY_RETRIES_PER_BATCH);
    assert.equal(waits.length, BUSY_RETRIES_PER_BATCH);
    assert.equal(loadConfig().site.lastPushedTs, undefined);
  });
});

test('the waits of one push are bounded in total', async () => {
  // Every batch is busy four times at the 60s cap, then accepted: 240s a batch against a 600s total.
  await withDevice(2000, {}, async () => {
    const tries = new Map();
    const site = fakeSite((b) => {
      const k = b.rows[0].ts;
      tries.set(k, (tries.get(k) ?? 0) + 1);
      return tries.get(k) <= 4 ? busy('120') : undefined;
    });
    const { waits, sleep } = recorder();
    await assert.rejects(push(loadConfig(), { log: () => {}, fetch: site.fetch, sleep }), /Upload stopped after 1000 rows/);
    assert.equal(waits.reduce((a, b) => a + b, 0), BUSY_WAIT_TOTAL_MS);
    assert.ok(waits.every((w) => w === BUSY_WAIT_MAX_MS));
  });
});

test('a scheduled run waits at most its own shorter bound, then stops for the next run', async () => {
  const approval = { url: SITE, tokenHash: tokenHash(TOKEN), granularity: 'hour' };
  await withDevice(10, { granularity: 'hour', autoPush: approval }, async () => {
    const site = fakeSite(() => busy('60'));
    const { waits, sleep } = recorder();
    await assert.rejects(
      push(loadConfig(), { auto: true, granularity: 'hour', log: () => {}, fetch: site.fetch, sleep }),
      /site is busy \(HTTP 429\)\. Upload stopped after 0 rows; the next scheduled run continues it/,
    );
    assert.equal(waits.reduce((a, b) => a + b, 0), BUSY_WAIT_TOTAL_AUTO_MS);
    assert.equal(site.requests.length, waits.length + 1);
  });
});

test('an interrupted replacement continues after the last acknowledged batch, without a second delete', async () => {
  await withDevice(1201, { lastPushedGranularity: 'hour', lastPushedTs: '2025-01-01T05:00:00Z' }, async (rows) => {
    const first = fakeSite((_b, n) => (n >= 2 ? busy('1') : undefined));
    await assert.rejects(push(loadConfig(), { all: true, log: () => {}, fetch: first.fetch, sleep: async () => {} }), /site is busy/);
    assert.equal(first.requests[0].replaceDevice, true);
    let site = loadConfig().site;
    assert.equal(site.replacePending, true, 'the replacement is still pending');
    assert.equal(site.pushProgress.ts, rows[499].ts);
    assert.equal(site.pushProgress.replace, true);

    const second = fakeSite();
    const logs = [];
    assert.equal(await push(loadConfig(), { log: (s) => logs.push(s), fetch: second.fetch }), 702);
    assert.deepEqual(second.requests.map((r) => r.rows.length), [500, 202]);
    assert.equal(second.requests[0].rows[0].ts, rows[499].ts, 'starts at the last acknowledged period');
    assert.ok(second.requests.every((r) => r.rows.every((x) => x.ts >= rows[499].ts)), 'no earlier batch is resent');
    assert.ok(second.requests.every((r) => r.replaceDevice === undefined), 'the delete is not sent again');
    assert.ok(logs.some((l) => l.includes(`Continuing an interrupted upload from ${rows[499].ts}`)));
    site = loadConfig().site;
    assert.equal(site.replacePending, undefined);
    assert.equal(site.pushProgress, undefined);
    assert.equal(site.lastPushedGranularity, 'hour');
    assert.equal(site.lastPushedTs, rows.at(-1).ts);
  });
});

test('an interrupted granularity change continues; a different granularity, --all or another token starts over', async () => {
  for (const [label, next, change] of [
    ['same granularity', { granularity: 'day' }, () => {}],
    ['other granularity', { granularity: 'week' }, () => {}],
    ['--all', { granularity: 'day', all: true }, () => {}],
    ['relinked token', { granularity: 'day' }, (cfg) => { cfg.site.token = 'another-token'; }],
  ]) {
    // 1100 days of hourly rows fold into 1100 daily rows: batches of 500, 500 and 100.
    await withDevice(24 * 1100, {}, async () => {
      const first = fakeSite((_b, n) => (n >= 2 ? busy('1') : undefined));
      await assert.rejects(push(loadConfig(), { granularity: 'day', log: () => {}, fetch: first.fetch, sleep: async () => {} }), /site is busy/);
      assert.equal(first.requests[0].rows.length, 500);
      assert.equal(first.requests[0].replaceDevice, true);
      const cfg = loadConfig();
      change(cfg);
      saveConfig(cfg);
      const second = fakeSite();
      await push(loadConfig(), { ...next, log: () => {}, fetch: second.fetch });
      if (label === 'same granularity') {
        assert.equal(second.requests[0].replaceDevice, undefined, label);
        assert.equal(second.requests[0].rows[0].ts, first.requests[0].rows.at(-1).ts, label);
        assert.equal(second.requests.length, 2, label);
      } else {
        assert.equal(second.requests[0].replaceDevice, true, label);
        assert.equal(second.requests[0].rows[0].ts, periodStart('2025-01-01T00:00:00Z', next.granularity), label);
      }
      assert.equal(loadConfig().site.replacePending, undefined, label);
    });
  }
});

test('a replacement with a rejected row stays pending and is sent whole again, even if it was interrupted', async () => {
  await withDevice(1201, {}, async (rows) => {
    // First batch: one row rejected. Second batch: busy until the push stops.
    const first = fakeSite((b, n) => (n === 1
      ? new Response(JSON.stringify({ accepted: b.rows.length - 1, rejected: [{ index: 3, reason: 'bad' }], replaced: true }), { status: 200 })
      : busy('1')));
    await assert.rejects(push(loadConfig(), { all: true, log: () => {}, fetch: first.fetch, sleep: async () => {} }), /site is busy/);
    let site = loadConfig().site;
    assert.equal(site.replacePending, true);
    assert.equal(site.pushProgress, undefined, 'no resume point past a rejected row');
    assert.equal(site.lastPushedTs, rows[3].ts);

    const second = fakeSite();
    await push(loadConfig(), { log: () => {}, fetch: second.fetch });
    assert.equal(second.requests[0].replaceDevice, true, 'the whole replacement is sent again');
    assert.equal(second.requests[0].rows[0].ts, rows[0].ts);
    assert.deepEqual(second.requests.map((r) => r.rows.length), [500, 500, 201]);
    site = loadConfig().site;
    assert.equal(site.replacePending, undefined);
    assert.equal(site.pushProgress, undefined);
  });
});
