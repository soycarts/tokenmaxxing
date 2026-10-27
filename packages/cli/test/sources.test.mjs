import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeHome, isolatedEnv, readBuckets, runCli } from './helpers.mjs';
import { loadConfig } from '../dist/config.js';
import { push } from '../dist/site.js';

const envFor = (home) => isolatedEnv(home, { TZ: 'UTC' });
const configPath = (home) => join(home, '.tokenmaxxing', 'config.json');
const config = (home) => JSON.parse(readFileSync(configPath(home), 'utf8'));

test('sources add preserves plans, link, device and other sources, then sync collects the new root', async () => {
  const home = fakeHome();
  const env = envFor(home);
  assert.equal((await runCli(['init'], env)).code, 0);
  const before = config(home);
  before.plans = { claude: [{ plan: 'max-20x', qty: 2 }] };
  before.site.token = 'fixture-device-token';
  before.site.handle = 'fixture-user';
  before.site.lastPushedTs = '2026-09-22T06:00:00Z';
  writeFileSync(configPath(home), JSON.stringify(before));

  const extra = join(home, '.claude-second');
  mkdirSync(join(extra, 'projects', 'example'), { recursive: true });
  writeFileSync(join(extra, 'projects', 'example', 'other.jsonl'), JSON.stringify({
    type: 'assistant', timestamp: '2026-07-05T00:30:00.000Z', requestId: 'extra-request',
    message: { id: 'extra-message', model: 'claude-fable-5', usage: { input_tokens: 7, output_tokens: 3 } },
  }) + '\n');
  const add = await runCli(['sources', 'add', 'claude', extra], env);
  assert.equal(add.code, 0, add.stderr);
  assert.match(add.stdout, /no upload was started/i);
  const after = config(home);
  assert.deepEqual(after.sources.claude.paths, [...before.sources.claude.paths, extra]);
  assert.deepEqual(after.sources.codex, before.sources.codex);
  assert.deepEqual(after.sources.gemini, before.sources.gemini);
  assert.deepEqual(after.plans, before.plans);
  assert.equal(after.site.token, before.site.token);
  assert.equal(after.site.handle, before.site.handle);
  assert.equal(after.site.url, before.site.url);
  assert.equal(after.site.lastPushedTs, undefined);
  assert.equal(after.site.pendingSourceBackfillRevision, after.sourceRevision);
  assert.equal(after.deviceId, before.deviceId);

  const list = await runCli(['sources', 'list'], env);
  assert.equal(list.code, 0);
  assert.match(list.stdout, /claude: enabled/);
  assert.ok(list.stdout.includes(extra));
  assert.doesNotMatch(list.stdout, /fixture-device-token/);

  const synced = await runCli(['sync', '--quiet'], env);
  assert.equal(synced.code, 0, synced.stderr);
  assert.equal(readBuckets(home).rows.get('2026-07-05T00:00:00Z|claude|claude-fable-5').requests, 6);
});

test('historical added-root usage is upserted after sync and retry, without deleting site rows', async () => {
  const home = fakeHome({ codex: false, gemini: false });
  const env = envFor(home);
  assert.equal((await runCli(['init'], env)).code, 0);
  const before = config(home);
  before.site = { url: 'https://example.invalid', token: 'fixture-token', lastPushedTs: '2026-07-05T00:00:00Z' };
  writeFileSync(configPath(home), JSON.stringify(before));
  const extra = join(home, '.claude-second');
  mkdirSync(join(extra, 'projects', 'example'), { recursive: true });
  writeFileSync(join(extra, 'projects', 'example', 'old.jsonl'), JSON.stringify({
    type: 'assistant', timestamp: '2025-01-02T10:00:00.000Z', requestId: 'historical-request',
    message: { id: 'historical-message', model: 'claude-fable-5', usage: { input_tokens: 7, output_tokens: 3 } },
  }) + '\n');
  assert.equal((await runCli(['sources', 'add', 'claude', extra], env)).code, 0);

  const oldLog = join(extra, 'projects', 'example', 'old.jsonl');
  const logBody = readFileSync(oldLog, 'utf8');
  rmSync(join(extra, 'projects'), { recursive: true });
  const missingSync = await runCli(['sync', '--quiet'], env);
  assert.equal(missingSync.code, 1, 'missing added root must not mark backfill synced');
  assert.ok(config(home).site.pendingSourceBackfillRevision);
  mkdirSync(join(extra, 'projects', 'example'), { recursive: true });
  writeFileSync(oldLog, logBody);

  const oldHome = process.env.HOME, oldTmx = process.env.TOKENMAXXING_HOME, oldFetch = globalThis.fetch;
  process.env.HOME = home;
  process.env.TOKENMAXXING_HOME = join(home, '.tokenmaxxing');
  try {
    await assert.rejects(push(loadConfig(), { log: () => {} }), /needs a completed sync/);
    assert.ok(config(home).site.pendingSourceBackfillRevision);
    assert.equal((await runCli(['sync', '--quiet'], env)).code, 0);

    const requests = [];
    let badIndex = true;
    let rejectOnce = true;
    let addDuringUpload = false;
    const third = join(home, '.claude-third');
    mkdirSync(join(third, 'projects'), { recursive: true });
    globalThis.fetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      requests.push(body);
      if (addDuringUpload) {
        addDuringUpload = false;
        assert.equal((await runCli(['sources', 'add', 'claude', third], env)).code, 0);
      }
      return new Response(JSON.stringify(badIndex
        ? { accepted: body.rows.length - 1, rejected: [{ index: body.rows.length }] }
        : rejectOnce ? { accepted: body.rows.length - 1, rejected: [{ index: 0 }] }
          : { accepted: body.rows.length, rejected: [] }),
      { status: 200, headers: { 'content-type': 'application/json' } });
    };
    await assert.rejects(push(loadConfig(), { log: () => {} }), /invalid acknowledgement/);
    assert.ok(config(home).site.pendingSourceBackfillRevision, 'invalid rejection index keeps backfill pending');
    badIndex = false;
    await push(loadConfig(), { log: () => {} });
    assert.ok(config(home).site.pendingSourceBackfillRevision, 'rejected row keeps backfill pending');
    rejectOnce = false;
    addDuringUpload = true;
    await push(loadConfig(), { log: () => {} });
    assert.equal(config(home).site.pendingSourceBackfillRevision, 2, 'root added during upload stays pending');
    await assert.rejects(push(loadConfig(), { log: () => {} }), /needs a completed sync/);
    assert.equal((await runCli(['sync', '--quiet'], env)).code, 0);
    await push(loadConfig(), { log: () => {} });
    assert.equal(config(home).site.pendingSourceBackfillRevision, undefined);
    assert.ok(requests[0].rows.some((r) => r.ts === '2025-01-02T10:00:00Z' && r.input === 7));
    assert.ok(requests[1].rows.some((r) => r.ts === '2025-01-02T10:00:00Z' && r.input === 7));
    assert.equal(requests[0].replaceDevice, undefined);
    assert.equal(requests[1].replaceDevice, undefined);
    assert.equal(requests[2].replaceDevice, undefined);
    assert.equal(requests[3].replaceDevice, undefined);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    if (oldTmx === undefined) delete process.env.TOKENMAXXING_HOME; else process.env.TOKENMAXXING_HOME = oldTmx;
  }
});

test('sources add rejects missing roots and skips aliases without rewriting configuration', async () => {
  const home = fakeHome({ codex: false, gemini: false });
  const env = envFor(home);
  assert.equal((await runCli(['init'], env)).code, 0);
  const original = readFileSync(configPath(home), 'utf8');
  const missing = await runCli(['sources', 'add', 'claude', join(home, 'missing')], env);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /must contain a readable projects directory/);
  assert.equal(readFileSync(configPath(home), 'utf8'), original);

  const alias = join(home, '.claude-alias');
  mkdirSync(alias);
  symlinkSync(join(home, '.claude', 'projects'), join(alias, 'projects'));
  const duplicate = await runCli(['sources', 'add', 'claude', alias], env);
  assert.equal(duplicate.code, 0, duplicate.stderr);
  assert.match(duplicate.stdout, /points to the same Claude projects directory/);
  assert.equal(readFileSync(configPath(home), 'utf8'), original);
});

test('sync skips existing configured aliases while keeping the first root cursor path', async () => {
  const home = fakeHome({ codex: false, gemini: false });
  const env = envFor(home);
  const alias = join(home, '.claude-alias');
  mkdirSync(alias);
  symlinkSync(join(home, '.claude', 'projects'), join(alias, 'projects'));
  assert.equal((await runCli(['init'], env)).code, 0);
  const before = config(home);
  before.sources.claude.paths.push(alias);
  writeFileSync(configPath(home), JSON.stringify(before));
  const sync = await runCli(['sync'], env);
  assert.equal(sync.code, 0, sync.stderr);
  assert.match(sync.stdout, /claude 2 files \(0 changed/);
  const cursors = JSON.parse(readFileSync(join(home, '.tokenmaxxing', 'cursors.json'), 'utf8'));
  assert.equal(Object.keys(cursors.sources.claude.files).length, 2);
  assert.ok(Object.keys(cursors.sources.claude.files).every((p) => p.startsWith(join(home, '.claude', 'projects'))));
});
