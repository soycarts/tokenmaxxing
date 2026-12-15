import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers.mjs';
import { emptyBucket } from '../dist/bucket.js';
import { defaultConfig, loadConfig, saveConfig } from '../dist/config.js';
import { push } from '../dist/site.js';

test('a failed middle batch keeps historical backfill pending and continues after the last acknowledged batch', async () => {
  const home = tmp('tmx-batching-');
  const tmx = join(home, '.tokenmaxxing');
  mkdirSync(tmx);
  const oldHome = process.env.HOME, oldTmx = process.env.TOKENMAXXING_HOME, oldFetch = globalThis.fetch;
  process.env.HOME = home;
  process.env.TOKENMAXXING_HOME = tmx;
  try {
    const cfg = defaultConfig();
    cfg.sourceRevision = 1;
    cfg.site = { url: 'https://example.invalid', token: 'fixture-token', pendingSourceBackfillRevision: 1 };
    saveConfig(cfg);
    writeFileSync(join(tmx, 'cursors.json'), JSON.stringify({ v: 1, sourceRevision: 1, sources: {} }));
    const rows = Array.from({ length: 1201 }, (_, i) => ({
      ...emptyBucket(new Date(Date.UTC(2025, 0, 1) + i * 3600e3).toISOString().replace('.000Z', 'Z'), 'claude', 'test-model'),
      input: 1, requests: 1,
    }));
    writeFileSync(join(tmx, 'buckets.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');

    const requests = [];
    let failSecond = true;
    globalThis.fetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      requests.push(body);
      if (failSecond && requests.length === 2) return new Response('{}', { status: 503 });
      return new Response(JSON.stringify({ accepted: body.rows.length, rejected: [] }), { status: 200 });
    };
    await assert.rejects(push(loadConfig(), { log: () => {} }), /returned HTTP 503/);
    assert.deepEqual(requests.map((r) => r.rows.length), [500, 500]);
    assert.equal(loadConfig().site.pendingSourceBackfillRevision, 1);
    assert.equal(loadConfig().site.lastPushedTs, rows[499].ts);

    failSecond = false;
    requests.length = 0;
    assert.equal(await push(loadConfig(), { log: () => {} }), 702);
    assert.deepEqual(requests.map((r) => r.rows.length), [500, 202]);
    assert.equal(requests[0].rows[0].ts, rows[499].ts, 'retry begins at the last acknowledged period, not the oldest row');
    assert.ok(requests.every((r) => r.replaceDevice === undefined));
    assert.equal(loadConfig().site.pendingSourceBackfillRevision, undefined);
    assert.equal(loadConfig().site.lastPushedTs, rows.at(-1).ts);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    if (oldTmx === undefined) delete process.env.TOKENMAXXING_HOME; else process.env.TOKENMAXXING_HOME = oldTmx;
  }
});
