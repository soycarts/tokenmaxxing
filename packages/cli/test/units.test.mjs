import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fmtTokens, fmtUsd } from '../dist/format.js';
import { roi, MONTH_DAYS } from '../dist/plans.js';
import { parsePeriod } from '../dist/period.js';
import { loadBuckets, compactBuckets, appendBuckets } from '../dist/store.js';
import { emptyBucket, hourOf } from '../dist/bucket.js';
import { BoundedSet } from '../dist/dedup.js';
import { planPush, PUSH_BATCH, linkCode } from '../dist/site.js';
import { addCodexNotify, removeCodexNotify, addClaudeHook, removeClaudeHook } from '../dist/hook.js';
import { launchdPlist, cronLine, parseScheduleInterval } from '../dist/schedule.js';
import { lineDiff } from '../dist/prompt.js';
import { tmp } from './helpers.mjs';

test('number formatting', () => {
  assert.equal(fmtTokens(950), '950');
  assert.equal(fmtTokens(2900), '2.9k');
  assert.equal(fmtTokens(317_500_000), '317.5M');
  assert.equal(fmtTokens(23_080_000_000), '23.1B');
  assert.equal(fmtUsd(4476.25), '$4,476.25');
  assert.equal(fmtUsd(0.5), '$0.50');
});

test('ROI prorates the monthly price to the period', () => {
  assert.equal(MONTH_DAYS, 30.4375);
  assert.ok(Math.abs(roi(4360, 200, 30) - 4360 / ((200 * 30) / 30.4375)) < 1e-12);
});

test('periods use local calendar days', () => {
  const now = new Date(2026, 8, 22, 13, 0, 0);
  const p = parsePeriod('30d', now);
  assert.equal(p.sinceDate, '2026-08-23');
  assert.equal(p.untilDate, '2026-09-22');
  assert.equal(p.days, 30);
  assert.equal(parsePeriod('2026-09-15', now).days, 7);
  assert.throws(() => parsePeriod('lastweek', now));
});

test('hourOf floors to the UTC hour', () => {
  assert.equal(hourOf('2026-09-22T13:59:59.999Z'), '2026-09-22T13:00:00Z');
  assert.equal(hourOf('nope'), null);
});

test('buckets: last row per key wins; compaction keeps only those', async () => {
  const dir = tmp();
  const path = join(dir, 'buckets.jsonl');
  const a = { ...emptyBucket('2026-09-22T13:00:00Z', 'claude', 'm'), input: 1 };
  const b = { ...a, input: 5 };
  const c = { ...emptyBucket('2026-09-22T14:00:00Z', 'codex', 'x'), output: 2 };
  appendBuckets([a, c], path);
  appendBuckets([b], path);
  writeFileSync(path, readFileSync(path, 'utf8') + 'not json\n');
  const loaded = await loadBuckets(path);
  assert.equal(loaded.rows.size, 2);
  assert.equal(loaded.rows.get('2026-09-22T13:00:00Z|claude|m').input, 5);
  assert.equal(loaded.bad, 1);
  compactBuckets(loaded.rows, path);
  const again = await loadBuckets(path);
  assert.equal(again.lines, 2);
  assert.equal(again.rows.get('2026-09-22T13:00:00Z|claude|m').input, 5);
});

test('BoundedSet evicts least-recently-seen keys', () => {
  const s = new BoundedSet(3);
  for (const k of ['a', 'b', 'c']) s.add(k);
  assert.equal(s.add('a'), false); // refresh
  s.add('d');
  assert.deepEqual(s.toJSON(), ['c', 'a', 'd']);
});

test('push batches at 500 rows and filters by lastPushedTs', () => {
  const rows = [];
  for (let i = 0; i < 1201; i++) rows.push(emptyBucket(new Date(Date.UTC(2026, 0, 1) + i * 3600e3).toISOString().slice(0, 13) + ':00:00Z', 'claude', 'm'));
  const plan = planPush(rows);
  assert.equal(PUSH_BATCH, 500);
  assert.deepEqual(plan.batches.map((b) => b.length), [500, 500, 201]);
  assert.equal(planPush(rows, rows[1200].ts).rows.length, 1);
  assert.match(linkCode(), /^[A-HJ-NP-Z2-9]{8}$/);
});

test('codex notify insertion is reversible and stays top-level', () => {
  for (const t of ['', 'model = "x"\n', 'model = "x"\n\n[profiles.a]\nk = 1\n', '# c\n[a]\nb = 2']) {
    const added = addCodexNotify(t);
    const firstTable = added.search(/^\s*\[/m);
    assert.ok(firstTable === -1 || added.indexOf('notify = [') < firstTable);
    assert.equal(removeCodexNotify(added), t);
  }
});

test('claude hook add/remove round-trips', () => {
  const s = { hooks: { Stop: [{ matcher: '', hooks: [{ type: 'command', command: 'other' }] }] }, x: 1 };
  assert.deepEqual(removeClaudeHook(addClaudeHook(s)), s);
  assert.deepEqual(removeClaudeHook(addClaudeHook({})), {});
});

test('schedule definitions use local calendar cadences and upload only with opt-in', () => {
  const plist = launchdPlist('/opt/node/bin/node', '/Users/x/.tokenmaxxing/scheduled-cli', '/Users/x/.tokenmaxxing', false);
  assert.match(plist, /<key>StartCalendarInterval<\/key><array><dict><key>Minute<\/key><integer>0<\/integer><\/dict><dict><key>Minute<\/key><integer>30<\/integer><\/dict><\/array>/);
  assert.doesNotMatch(plist, /RunAtLoad|StartInterval/);
  assert.match(plist, /scheduled-cli\/dist\/cli\.js<\/string><string>scheduled-run<\/string>/);
  assert.doesNotMatch(plist, /--push|npx/);
  assert.match(launchdPlist('/usr/bin/node', '/runtime', '/data', true), /<string>--push<\/string>/);
  assert.match(cronLine('/usr/bin/node', '/runtime'), /^\*\/30 \* \* \* \* .*scheduled-run.*# tokenmaxxing sync$/);
  assert.doesNotMatch(cronLine('/usr/bin/node', '/runtime'), /--push|npx/);
  for (const [interval, cron, calendar] of [
    ['1h', '0 * * * *', '<key>Minute</key><integer>0</integer>'],
    ['1d', '0 0 * * *', '<key>Hour</key><integer>0</integer><key>Minute</key><integer>0</integer>'],
    ['1w', '0 0 * * 1', '<key>Weekday</key><integer>1</integer><key>Hour</key><integer>0</integer><key>Minute</key><integer>0</integer>'],
  ]) {
    assert.ok(cronLine('/usr/bin/node', '/runtime', undefined, true, interval).startsWith(`${cron} `));
    const body = launchdPlist('/usr/bin/node', '/runtime', '/data', true, undefined, interval);
    assert.ok(body.includes(calendar));
    assert.doesNotMatch(body, /RunAtLoad|StartInterval/);
  }
  assert.equal(parseScheduleInterval(undefined), '30m');
  for (const bad of [true, '', '0m', '20m', '2h', '7d', '30', '1W'])
    assert.throws(() => parseScheduleInterval(bad), /--interval must be one of/);
});

test('lineDiff marks additions and removals', () => {
  assert.equal(lineDiff('a\nb\n', 'a\nc\n'), '  a\n- b\n+ c');
});

test('report lists unpriced models with their override note', async () => {
  const { buildReport, renderReport } = await import('../dist/report.js');
  const { defaultConfig } = await import('../dist/config.js');
  const now = new Date();
  const ts = new Date(now.getTime() - 3600e3).toISOString().slice(0, 13) + ':00:00Z';
  const rows = [{ ...emptyBucket(ts, 'codex', 'codex-auto-review'), input: 1000 }, { ...emptyBucket(ts, 'codex', 'mystery-model'), input: 5 }];
  const rep = buildReport(rows, parsePeriod('7d', now), defaultConfig());
  assert.deepEqual(rep.unpriced, [
    { source: 'codex', model: 'codex-auto-review', tokens: 1000, note: 'bundled reviewer, no list price' },
    { source: 'codex', model: 'mystery-model', tokens: 5 },
  ]);
  assert.match(renderReport(rep), /Unpriced models \(0 tokens counted toward \$\): codex\/codex-auto-review \(1\.0k tokens — bundled reviewer, no list price\), codex\/mystery-model \(5 tokens\)/);
});

test('report lists a model listed at $0 upstream as unpriced with that note', async () => {
  const { buildReport, renderReport } = await import('../dist/report.js');
  const { defaultConfig } = await import('../dist/config.js');
  const { _setTables } = await import('../dist/pricing/index.js');
  _setTables({ litellm: { 'gemini-free-exp': { input_cost_per_token: 0, output_cost_per_token: 0 } }, modelsdev: {}, overrides: {} });
  try {
    const now = new Date();
    const ts = new Date(now.getTime() - 3600e3).toISOString().slice(0, 13) + ':00:00Z';
    const rep = buildReport([{ ...emptyBucket(ts, 'gemini', 'gemini-free-exp'), input: 700, output: 50 }], parsePeriod('7d', now), defaultConfig());
    assert.deepEqual(rep.unpriced, [{ source: 'gemini', model: 'gemini-free-exp', tokens: 750, note: 'listed at $0 upstream' }]);
    assert.equal(rep.rows[0].cost, null);
    assert.match(renderReport(rep), /gemini\/gemini-free-exp \(750 tokens — listed at \$0 upstream\)/);
  } finally {
    _setTables({ litellm: undefined, modelsdev: undefined, overrides: undefined });
  }
});

// --- push granularity ---
import { statSync } from 'node:fs';
import { periodStart, foldRows, checkedPushSite, link, push, SiteError } from '../dist/site.js';
import { parseArgs } from '../dist/cli.js';
import { defaultConfig, loadConfig, saveConfig } from '../dist/config.js';

test('periodStart aligns to hour, UTC day, and Monday-start week', () => {
  const ts = '2026-09-23T13:00:00Z'; // a Wednesday
  assert.equal(periodStart(ts, 'hour'), ts);
  assert.equal(periodStart(ts, 'day'), '2026-09-23T00:00:00Z');
  assert.equal(periodStart(ts, 'week'), '2026-09-21T00:00:00Z');
  assert.equal(periodStart('2026-09-21T00:00:00Z', 'week'), '2026-09-21T00:00:00Z'); // Monday stays
  assert.equal(periodStart('2026-09-20T23:00:00Z', 'week'), '2026-09-14T00:00:00Z'); // Sunday goes back
});

test('foldRows sums hourly rows into one row per period, source and model', () => {
  const mk = (ts, model, input) => ({ ...emptyBucket(ts, 'claude', model), input, output: 1, requests: 1 });
  const rows = [
    mk('2026-09-23T01:00:00Z', 'm1', 10),
    mk('2026-09-23T02:00:00Z', 'm1', 5),
    mk('2026-09-23T02:00:00Z', 'm2', 7),
    mk('2026-09-24T09:00:00Z', 'm1', 1),
  ];
  assert.equal(foldRows(rows, 'hour'), rows);
  const day = foldRows(rows, 'day');
  assert.deepEqual(day.map((r) => [r.ts, r.model, r.input, r.output, r.requests]), [
    ['2026-09-23T00:00:00Z', 'm1', 15, 2, 2],
    ['2026-09-23T00:00:00Z', 'm2', 7, 1, 1],
    ['2026-09-24T00:00:00Z', 'm1', 1, 1, 1],
  ]);
  const week = foldRows(rows, 'week');
  assert.deepEqual(week.map((r) => [r.ts, r.model, r.input]), [
    ['2026-09-21T00:00:00Z', 'm1', 16],
    ['2026-09-21T00:00:00Z', 'm2', 7],
  ]);
});

test('planPush with day granularity resends the whole current day and reports the hourly mark', () => {
  const mk = (ts) => ({ ...emptyBucket(ts, 'claude', 'm'), input: 1 });
  const rows = [mk('2026-09-23T01:00:00Z'), mk('2026-09-23T05:00:00Z'), mk('2026-09-24T02:00:00Z')];
  const plan = planPush(rows, '2026-09-23T05:00:00Z', 'day');
  assert.equal(plan.granularity, 'day');
  assert.deepEqual(plan.rows.map((r) => [r.ts, r.input]), [['2026-09-23T00:00:00Z', 2], ['2026-09-24T00:00:00Z', 1]]);
  assert.equal(plan.maxHourlyTs, '2026-09-24T02:00:00Z');
});

test('parseArgs accepts space-separated --granularity and -- end-of-flags', () => {
  const a = parseArgs(['push', '--granularity', 'day', '--dry-run']);
  assert.equal(a.cmd, 'push');
  assert.equal(a.flags.granularity, 'day');
  assert.equal(a.flags['dry-run'], true);
  assert.deepEqual(a.pos, []);
  const b = parseArgs(['plan', 'add', '--', '--not-a-flag']);
  assert.deepEqual(b.pos, ['add', '--not-a-flag']);
});

test('checkedPushSite normalizes valid URLs and rejects invalid ones', () => {
  assert.equal(checkedPushSite('https://tokenmaxxing.fyi/'), 'https://tokenmaxxing.fyi');
  assert.equal(checkedPushSite('  https://TOKENMAXXING.FYI:443/  '), 'https://tokenmaxxing.fyi');
  assert.equal(checkedPushSite('http://127.0.0.1:3020/'), 'http://127.0.0.1:3020');
  assert.equal(checkedPushSite('http://localhost:3020'), 'http://localhost:3020');
  assert.equal(checkedPushSite('http://[::1]:3020'), 'http://[::1]:3020');
  assert.throws(() => checkedPushSite('http://tokenmaxxing.fyi'), SiteError);
  assert.throws(() => checkedPushSite('ftp://tokenmaxxing.fyi'), SiteError);
  assert.throws(() => checkedPushSite('https://user:pass@tokenmaxxing.fyi'), SiteError);
  assert.throws(() => checkedPushSite('https://tokenmaxxing.fyi?a=1'), SiteError);
  assert.throws(() => checkedPushSite('https://tokenmaxxing.fyi#frag'), SiteError);
  assert.throws(() => checkedPushSite('not-a-url'), SiteError);
});

test('link retries 202, 204, 429 Retry-After and transient 503, then saves config with 0o600', async () => {
  const prevHome = process.env.TOKENMAXXING_HOME;
  const prevSite = process.env.TOKENMAXXING_SITE;
  const prevPoll = process.env.TOKENMAXXING_POLL_MS;
  const dir = tmp();
  process.env.TOKENMAXXING_HOME = dir;
  delete process.env.TOKENMAXXING_SITE;
  delete process.env.TOKENMAXXING_POLL_MS;
  try {
    const cfg = defaultConfig();
    const responses = [
      new Response(null, { status: 202 }),
      new Response(null, { status: 204 }),
      new Response(null, { status: 429, headers: { 'retry-after': '0' } }),
      new Response(null, { status: 503 }),
      new Response(JSON.stringify({ pending: true }), { status: 200, headers: { 'content-type': 'application/json' } }),
      new Response(JSON.stringify({ token: 'tmx_test', handle: 'demo' }), { status: 200, headers: { 'content-type': 'application/json' } }),
    ];
    let calls = 0;
    const logs = [];
    const res = await link(cfg, {
      site: 'https://example.test',
      intervalMs: 10,
      timeoutMs: 10_000,
      log: (s) => logs.push(s),
      fetch: async () => responses[calls++] ?? new Response(null, { status: 500 }),
    });
    assert.equal(calls, 6);
    assert.equal(res.handle, 'demo');
    assert.equal(loadConfig().site.token, 'tmx_test');
    if (process.platform !== 'win32') {
      assert.equal(statSync(join(dir, 'config.json')).mode & 0o777, 0o600);
    }

    // Exhausting transient 503s throws SiteError
    let errCalls = 0;
    await assert.rejects(
      () =>
        link(defaultConfig(), {
          site: 'https://example.test',
          intervalMs: 10,
          timeoutMs: 10_000,
          log: () => {},
          fetch: async () => {
            errCalls++;
            return new Response(null, { status: 503 });
          },
        }),
      /HTTP 503/,
    );
    assert.equal(errCalls, 4);
  } finally {
    if (prevHome === undefined) delete process.env.TOKENMAXXING_HOME;
    else process.env.TOKENMAXXING_HOME = prevHome;
    if (prevSite === undefined) delete process.env.TOKENMAXXING_SITE;
    else process.env.TOKENMAXXING_SITE = prevSite;
    if (prevPoll === undefined) delete process.env.TOKENMAXXING_POLL_MS;
    else process.env.TOKENMAXXING_POLL_MS = prevPoll;
  }
});

test('push handles dry-run without mutating config, partial rejections, ad-hoc sites, and invalid config granularity', async () => {
  const prevHome = process.env.TOKENMAXXING_HOME;
  const prevSite = process.env.TOKENMAXXING_SITE;
  const dir = tmp();
  process.env.TOKENMAXXING_HOME = dir;
  delete process.env.TOKENMAXXING_SITE;
  try {
    const cfg = defaultConfig();
    cfg.site = { url: 'https://example.test', token: 'tmx_tok', handle: 'demo', granularity: 'hour' };
    saveConfig(cfg);
    appendBuckets(
      [
        { ...emptyBucket('2026-09-22T01:00:00Z', 'claude', 'm1'), input: 10 },
        { ...emptyBucket('2026-09-22T05:00:00Z', 'claude', 'm1'), input: 20 },
        { ...emptyBucket('2026-09-23T02:00:00Z', 'claude', 'm1'), input: 30 },
      ],
      join(dir, 'buckets.jsonl'),
    );

    const dryLogs = [];
    await push(loadConfig(), {
      granularity: 'day',
      dryRun: true,
      log: (s) => dryLogs.push(s),
      fetch: async () => {
        throw new Error('should not fetch in dryRun');
      },
    });
    assert.equal(loadConfig().site.granularity, 'hour', 'dry-run must not mutate config');
    assert.ok(dryLogs.some((l) => l.includes('daily totals')), 'should say daily, not dayly');
    assert.ok(dryLogs.some((l) => l.includes('"granularity":"day"') && l.includes('"replaceDevice":true')));

    // 401 failure must not persist granularity
    await assert.rejects(
      () => push(loadConfig(), { granularity: 'day', log: () => {}, fetch: async () => new Response(null, { status: 401 }) }),
      /rejected the token/,
    );
    assert.equal(loadConfig().site.granularity, 'hour');

    // Partial rejection pins lastPushedTs at earliestRejected and saves granularity
    const sentBodies = [];
    const pushed = await push(loadConfig(), {
      granularity: 'day',
      log: () => {},
      fetch: async (_u, init) => {
        sentBodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ accepted: 1, rejected: [{ index: 0, reason: 'bad' }], replaced: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    assert.equal(pushed, 1);
    assert.equal(sentBodies[0].granularity, 'day');
    assert.equal(sentBodies[0].replaceDevice, true);
    assert.equal(sentBodies[0].rows.length, 2);
    assert.equal(loadConfig().site.granularity, 'day');
    assert.equal(loadConfig().site.lastPushedGranularity, 'day');
    assert.equal(loadConfig().site.lastPushedTs, '2026-09-22T00:00:00Z');

    // Ad-hoc TOKENMAXXING_SITE sends replaceDevice and does not overwrite primary config state
    process.env.TOKENMAXXING_SITE = 'https://staging.example.test';
    const stagingBodies = [];
    await push(loadConfig(), {
      granularity: 'week',
      log: () => {},
      fetch: async (_u, init) => {
        stagingBodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ accepted: 1, rejected: [], replaced: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    delete process.env.TOKENMAXXING_SITE;
    assert.equal(stagingBodies[0].replaceDevice, true);
    assert.equal(loadConfig().site.granularity, 'day');
    assert.equal(loadConfig().site.lastPushedGranularity, 'day');
    assert.equal(loadConfig().site.lastPushedTs, '2026-09-22T00:00:00Z');

    // Same site with different case/default port is treated as sameSite: it updates this site's
    // push state. The earlier replacement had a rejected row, so it is still pending and resent whole.
    assert.equal(loadConfig().site.replacePending, true);
    const normBodies = [];
    await push(loadConfig(), {
      site: 'https://EXAMPLE.TEST:443/',
      log: () => {},
      fetch: async (_u, init) => {
        normBodies.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ accepted: 2, rejected: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    assert.equal(normBodies[0].replaceDevice, true);
    assert.equal(loadConfig().site.replacePending, undefined);
    assert.equal(loadConfig().site.lastPushedTs, '2026-09-23T02:00:00Z');

    // Invalid configured site.granularity survives unrelated saveConfig() and still fails closed
    const rawCfg = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
    rawCfg.site.granularity = 'daily';
    writeFileSync(join(dir, 'config.json'), JSON.stringify(rawCfg, null, 2));
    const loadedInvalid = loadConfig();
    saveConfig(loadedInvalid);
    await assert.rejects(
      () => push(loadConfig(), { log: () => {}, fetch: async () => new Response('{}', { status: 200 }) }),
      /Invalid site\.granularity/,
    );
    // A scheduled upload passes its approved granularity, and still fails closed
    await assert.rejects(
      () => push(loadConfig(), { granularity: 'hour', auto: true, log: () => {}, fetch: async () => new Response('{}', { status: 200 }) }),
      /Invalid site\.granularity/,
    );
    // Explicitly setting a valid granularity clears the invalid state
    const fixed = loadConfig();
    fixed.site.granularity = 'day';
    saveConfig(fixed);
    assert.equal(loadConfig().site.granularity, 'day');
  } finally {
    if (prevHome === undefined) delete process.env.TOKENMAXXING_HOME;
    else process.env.TOKENMAXXING_HOME = prevHome;
    if (prevSite === undefined) delete process.env.TOKENMAXXING_SITE;
    else process.env.TOKENMAXXING_SITE = prevSite;
  }
});
