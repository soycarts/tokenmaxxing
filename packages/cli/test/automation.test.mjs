import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { fakeHome, isolatedEnv, runCli } from './helpers.mjs';
import { checkedPushSite, tokenHash } from '../dist/site.js';
import { snapshotRuntime } from '../dist/schedule.js';

const configPath = home => join(home, '.tokenmaxxing', 'config.json');

test('upload destination accepts HTTPS origins and loopback HTTP only', () => {
  assert.equal(checkedPushSite('https://tokenmaxxing.fyi/'), 'https://tokenmaxxing.fyi');
  assert.equal(checkedPushSite('http://127.0.0.1:3000'), 'http://127.0.0.1:3000');
  for (const url of ['http://example.com', 'https://example.com/other', 'https://user:pass@example.com', 'https://example.com?x=1'])
    assert.throws(() => checkedPushSite(url), /HTTPS origin/);
});

test('automatic upload requires explicit linked approval and unchanged site, token, granularity', async () => {
  const home = fakeHome();
  const env = isolatedEnv(home);
  assert.equal((await runCli(['init'], env)).code, 0);
  assert.equal(statSync(configPath(home)).mode & 0o077, 0);
  const path = configPath(home), cfg = JSON.parse(readFileSync(path, 'utf8'));
  cfg.site = { url: 'https://tokenmaxxing.fyi', token: 'test-token', granularity: 'day' };
  writeFileSync(path, JSON.stringify(cfg));
  const pre = await runCli(['scheduled-run', '--push'], env);
  assert.equal(pre.code, 1);
  assert.match(pre.stderr, /not approved/);
  assert.doesNotMatch(pre.stdout + pre.stderr, /test-token/);
  cfg.site.autoPush = { url: cfg.site.url, tokenHash: tokenHash(cfg.site.token), granularity: 'day' };
  for (const mutation of [
    site => { site.url = 'https://other.example'; },
    site => { site.token = 'other-token'; },
    site => { site.granularity = 'hour'; },
  ]) {
    const changed = structuredClone(cfg);
    mutation(changed.site);
    writeFileSync(path, JSON.stringify(changed));
    const r = await runCli(['scheduled-run', '--push'], env);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /paused/);
    assert.doesNotMatch(r.stdout + r.stderr, /test-token|other-token/);
  }
  writeFileSync(path, JSON.stringify(cfg));
  const override = await runCli(['scheduled-run', '--push'], { ...env, TOKENMAXXING_SITE: 'https://other.example' });
  assert.equal(override.code, 1);
  assert.match(override.stderr, /override/);
});

test('schedule install --push validates link and does not alter scheduler without confirmation', async () => {
  const home = fakeHome(), env = isolatedEnv(home);
  assert.equal((await runCli(['init'], env)).code, 0);
  const missing = await runCli(['schedule', 'install', '--push'], env);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /Link this machine/);
  const path = configPath(home), cfg = JSON.parse(readFileSync(path, 'utf8'));
  cfg.site = { url: 'https://tokenmaxxing.fyi', token: 'test-token' };
  writeFileSync(path, JSON.stringify(cfg));
  const dry = await runCli(['schedule', 'install', '--push'], env);
  assert.equal(dry.code, 1);
  assert.match(dry.stdout, /sync \+ upload/);
  assert.doesNotMatch(dry.stdout + dry.stderr, /test-token/);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).site.autoPush, undefined);
});

test('schedule interval rejects missing, unsupported, and misplaced values without changing approval', async () => {
  const home = fakeHome(), env = isolatedEnv(home);
  assert.equal((await runCli(['init'], env)).code, 0);
  const path = configPath(home), before = readFileSync(path, 'utf8');
  for (const argv of [
    ['schedule', 'install', '--interval'],
    ['schedule', 'install', '--interval='],
    ['schedule', 'install', '--interval', '2h'],
    ['schedule', 'status', '--interval', '1w'],
    ['schedule', 'uninstall', '--interval', '1w'],
  ]) {
    const r = await runCli(argv, env);
    assert.equal(r.code, 1, argv.join(' '));
    assert.match(r.stderr, /--interval/, argv.join(' '));
    assert.equal(readFileSync(path, 'utf8'), before);
  }
  const weekly = await runCli(['schedule', 'install', '--interval', '1w'], env);
  assert.equal(weekly.code, 1);
  assert.match(weekly.stdout, /weekly \(Monday 00:00 local time\)/);
  assert.equal(readFileSync(path, 'utf8'), before);
});

test('approved scheduled run uploads once, while a redirect never forwards the bearer token', async () => {
  const home = fakeHome(), env = isolatedEnv(home);
  assert.equal((await runCli(['init'], env)).code, 0);
  let requests = 0, redirected = 0, redirect = false, malformed = false, rejected = false;
  const destination = createServer((req, res) => { redirected++; res.end(); });
  await new Promise(resolve => destination.listen(0, '127.0.0.1', resolve));
  const destUrl = `http://127.0.0.1:${destination.address().port}`;
  const server = createServer(async (req, res) => {
    requests++;
    assert.equal(req.headers.authorization, 'Bearer test-token');
    if (redirect) { res.writeHead(307, { location: destUrl + '/api/v1/push' }).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(malformed ? {} : rejected ? { accepted: body.rows.length - 1, rejected: [{ index: 0 }] } : { accepted: body.rows.length, rejected: [] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const site = `http://127.0.0.1:${server.address().port}`;
    const path = configPath(home), cfg = JSON.parse(readFileSync(path, 'utf8'));
    cfg.site = { url: site, token: 'test-token', autoPush: { url: site, tokenHash: tokenHash('test-token'), granularity: 'hour' } };
    writeFileSync(path, JSON.stringify(cfg));
    const ok = await runCli(['scheduled-run', '--push'], env);
    assert.equal(ok.code, 0, ok.stderr);
    assert.ok(requests > 0);
    assert.match(ok.stdout, /Scheduled sync \+ upload completed/);
    redirect = true;
    const bad = await runCli(['scheduled-run', '--push'], env);
    assert.equal(bad.code, 1);
    assert.equal(redirected, 0);
    assert.doesNotMatch(bad.stdout + bad.stderr, /test-token/);
    redirect = false; malformed = true;
    const badAck = await runCli(['scheduled-run', '--push'], env);
    assert.equal(badAck.code, 1);
    assert.match(badAck.stderr, /invalid acknowledgement/);
    malformed = false; rejected = true;
    const rejectedRows = await runCli(['scheduled-run', '--push'], env);
    assert.equal(rejectedRows.code, 1);
    assert.match(rejectedRows.stderr, /rejected 1 rows/);
    const status = JSON.parse(readFileSync(join(home, '.tokenmaxxing', 'schedule-status.json'), 'utf8'));
    assert.equal(status.result, 'failed');
    assert.equal(status.mode, 'sync + upload');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await new Promise(resolve => destination.close(resolve));
  }
});

test('copied runtime starts independently and runs local scheduled sync', async () => {
  const home = fakeHome(), env = isolatedEnv(home);
  assert.equal((await runCli(['init'], env)).code, 0);
  const previous = process.env.TOKENMAXXING_HOME;
  try {
    process.env.TOKENMAXXING_HOME = join(home, '.tokenmaxxing');
    snapshotRuntime();
  } finally {
    if (previous === undefined) delete process.env.TOKENMAXXING_HOME;
    else process.env.TOKENMAXXING_HOME = previous;
  }
  const runtime = join(home, '.tokenmaxxing', 'scheduled-cli');
  assert.equal(statSync(runtime).mode & 0o077, 0);
  const cli = join(runtime, 'dist', 'cli.js');
  const local = spawnSync(process.execPath, [cli, 'scheduled-run'], { env, encoding: 'utf8' });
  assert.equal(local.status, 0, local.stderr);
  assert.match(local.stdout, /Scheduled sync completed/);
  const denied = spawnSync(process.execPath, [cli, 'scheduled-run', '--push'], { env, encoding: 'utf8' });
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /not approved/);
});
