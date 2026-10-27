import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, saveConfig, type Granularity } from './config.js';
import { isFile, readJson, writeJsonAtomic } from './fsutil.js';
import { home, tmxHome } from './paths.js';
import { confirm, lineDiff } from './prompt.js';
import { checkedPushSite, SiteError, tokenHash } from './site.js';

export const LABEL = 'fyi.tokenmaxxing.sync';
const MARK = '# tokenmaxxing sync';
export type ScheduleInterval = '30m' | '1h' | '1d' | '1w';
const DEFAULT_INTERVAL: ScheduleInterval = '30m';
const CRON_INTERVAL: Record<ScheduleInterval, string> = {
  '30m': '*/30 * * * *', '1h': '0 * * * *', '1d': '0 0 * * *', '1w': '0 0 * * 1',
};
const INTERVAL_DESCRIPTION: Record<ScheduleInterval, string> = {
  '30m': 'every 30 minutes (:00 and :30 local time)',
  '1h': 'hourly (:00 local time)',
  '1d': 'daily (00:00 local time)',
  '1w': 'weekly (Monday 00:00 local time)',
};
export function parseScheduleInterval(value: string | boolean | undefined): ScheduleInterval {
  if (value === undefined) return DEFAULT_INTERVAL;
  if (value === '30m' || value === '1h' || value === '1d' || value === '1w') return value;
  throw new SiteError('--interval must be one of 30m, 1h, 1d, or 1w.');
}
const describeInterval = (value: ScheduleInterval) => `${value}, ${INTERVAL_DESCRIPTION[value]}`;
function calendarInterval(interval: ScheduleInterval): string {
  const entry = (parts: Record<string, number>) => `<dict>${Object.entries(parts).map(([k, v]) => `<key>${k}</key><integer>${v}</integer>`).join('')}</dict>`;
  const entries = interval === '30m' ? [entry({ Minute: 0 }), entry({ Minute: 30 })]
    : interval === '1h' ? [entry({ Minute: 0 })]
    : interval === '1d' ? [entry({ Hour: 0, Minute: 0 })]
    : [entry({ Weekday: 1, Hour: 0, Minute: 0 })];
  return `<key>StartCalendarInterval</key><array>${entries.join('')}</array>`;
}
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const sh = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";
export const runtimePath = () => join(tmxHome(), 'scheduled-cli');
export const plistPath = () => join(home(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const runStatusPath = () => join(tmxHome(), 'schedule-status.json');
export function recordScheduleRun(result: 'success' | 'failed', mode: 'local sync' | 'sync + upload'): void {
  writeJsonAtomic(runStatusPath(), { at: new Date().toISOString(), result, mode });
}
function runStatus(): string {
  const s = readJson<{ at?: string; result?: string; mode?: string } | null>(runStatusPath(), null);
  return s?.at && s.result ? `; last run ${s.result} ${s.at} (${s.mode || 'unknown mode'})` : '; no recorded run';
}

export function launchdPlist(node: string, runtime: string, tmx: string, push: boolean, envHome?: string, interval: ScheduleInterval = DEFAULT_INTERVAL): string {
  const args = [node, join(runtime, 'dist', 'cli.js'), 'scheduled-run', ...(push ? ['--push'] : [])];
  const env = { PATH: `${dirname(node)}:/usr/bin:/bin:/usr/sbin:/sbin`, ...(envHome ? { TOKENMAXXING_HOME: envHome } : {}) };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${LABEL}</string>
<key>ProgramArguments</key><array>${args.map(a => `<string>${esc(a)}</string>`).join('')}</array>
<key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k,v]) => `<key>${esc(k)}</key><string>${esc(v)}</string>`).join('')}</dict>
<!-- tokenmaxxing interval: ${interval} -->
${calendarInterval(interval)}
<key>StandardOutPath</key><string>${esc(join(tmx, 'schedule.log'))}</string>
<key>StandardErrorPath</key><string>${esc(join(tmx, 'schedule.log'))}</string>
</dict></plist>
`;
}

export function cronLine(node: string, runtime: string, envHome?: string, push = false, interval: ScheduleInterval = DEFAULT_INTERVAL): string {
  if ([node, runtime, envHome ?? '', tmxHome()].some(s => /[%\r\n]/.test(s))) throw new Error('Cron paths cannot contain percent signs or newlines.');
  const env = `PATH=${sh(`${dirname(node)}:/usr/bin:/bin`)}${envHome ? ` TOKENMAXXING_HOME=${sh(envHome)}` : ''}`;
  return `${CRON_INTERVAL[interval]} ${env} ${sh(node)} ${sh(join(runtime, 'dist', 'cli.js'))} scheduled-run${push ? ' --push' : ''} >>${sh(join(tmxHome(), 'schedule.log'))} 2>&1 ${MARK}`;
}
function installedLaunchdInterval(body: string): string {
  const explicit = body.match(/<!-- tokenmaxxing interval: (30m|1h|1d|1w) -->/)?.[1] as ScheduleInterval | undefined;
  if (explicit) return describeInterval(explicit);
  if (body.includes('<key>StartInterval</key><integer>1800</integer>')) return '30m, elapsed from launch (legacy)';
  return 'unknown cadence';
}
function installedCronInterval(line: string): string {
  const entry = Object.entries(CRON_INTERVAL).find(([, expr]) => line.startsWith(`${expr} `));
  return entry ? describeInterval(entry[0] as ScheduleInterval) : 'unknown cadence';
}

function readCrontab(): string {
  const r = spawnSync('crontab', ['-l'], { encoding: 'utf8' });
  if (r.status === 0) return r.stdout;
  if (r.stderr?.includes('no crontab for')) return '';
  throw new Error(`Cannot read crontab: ${(r.stderr || r.error?.message || 'unknown error').trim()}`);
}
function writeCrontab(body: string): void {
  const r = spawnSync('crontab', ['-'], { input: body, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`Cannot install crontab: ${(r.stderr || r.error?.message || 'unknown error').trim()}`);
}
export function snapshotRuntime(): void {
  const src = dirname(fileURLToPath(import.meta.url));
  if (!isFile(join(src, 'cli.js'))) throw new Error('Built CLI is missing; run npm run build first.');
  mkdirSync(tmxHome(), { recursive: true, mode: 0o700 });
  chmodSync(tmxHome(), 0o700);
  const dst = runtimePath(), tmp = `${dst}.${process.pid}.tmp`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { mode: 0o700 });
  cpSync(src, join(tmp, 'dist'), { recursive: true });
  const sourcePackage = JSON.parse(readFileSync(join(src, '..', 'package.json'), 'utf8'));
  writeFileSync(join(tmp, 'package.json'), JSON.stringify({ type: 'module', version: sourcePackage.version }) + '\n', { mode: 0o600 });
  rmSync(dst, { recursive: true, force: true });
  renameSync(tmp, dst);
  chmodSync(dst, 0o700);
}

export function approvedAutoPush(): { site: string; granularity: Granularity } {
  const cfg = loadConfig(), a = cfg.site.autoPush;
  if (!a || !cfg.site.token) throw new SiteError('Automatic upload is not approved. Reinstall with `schedule install --push`.');
  if (process.env.TOKENMAXXING_SITE) throw new SiteError('Automatic upload refuses a site environment override.');
  const site = checkedPushSite(cfg.site.url), granularity = cfg.site.granularity ?? 'hour';
  if (a.url !== site || a.tokenHash !== tokenHash(cfg.site.token) || a.granularity !== granularity)
    throw new SiteError('Automatic upload paused: site, account, or granularity changed. Reinstall with `schedule install --push`.');
  return { site, granularity };
}

function saveApproval(approval: ReturnType<typeof loadConfig>['site']['autoPush']): void {
  const current = loadConfig();
  if (approval && (!current.site.token || checkedPushSite(current.site.url) !== approval.url || tokenHash(current.site.token) !== approval.tokenHash || (current.site.granularity ?? 'hour') !== approval.granularity))
    throw new SiteError('Link or granularity changed during installation. Re-run `schedule install --push`.');
  if (approval) current.site.autoPush = approval;
  else delete current.site.autoPush;
  saveConfig(current);
}

export async function scheduleCommand(sub: string | undefined, opts: { yes: boolean; push?: boolean; interval?: string | boolean }, log = console.log): Promise<number> {
  const wantPush = !!opts.push, cfg = loadConfig(), envHome = process.env.TOKENMAXXING_HOME;
  if (wantPush && sub !== 'install') throw new SiteError('--push is only valid with `schedule install`.');
  if (opts.interval !== undefined && sub !== 'install') throw new SiteError('--interval is only valid with `schedule install`.');
  const interval = parseScheduleInterval(opts.interval);
  let approval: typeof cfg.site.autoPush;
  if (sub === 'install' && wantPush) {
    if (!cfg.site.token) throw new SiteError('Link this machine first with `tokenmaxxing link`.');
    if (process.env.TOKENMAXXING_SITE) throw new SiteError('Remove TOKENMAXXING_SITE before installing automatic upload.');
    approval = { url: checkedPushSite(cfg.site.url), tokenHash: tokenHash(cfg.site.token), granularity: cfg.site.granularity ?? 'hour' };
  }
  if (approval) log(`Upload approval: ${approval.url}, account @${cfg.site.handle || 'linked account'} (token fingerprint ${approval.tokenHash.slice(0, 12)}), ${approval.granularity} totals. Sends timestamps, source, model and token counts.`);
  const node = process.execPath, runtime = runtimePath();
  if (process.platform === 'darwin') {
    const path = plistPath(), exists = isFile(path), uid = process.getuid?.() ?? 0;
    if (sub === 'status' || sub === undefined) {
      const loaded = spawnSync('launchctl', ['print', `gui/${uid}/${LABEL}`], { stdio: 'ignore' }).status === 0;
      const installedBody = exists ? readFileSync(path, 'utf8') : '';
      const mode = exists && installedBody.includes('<string>--push</string>') ? 'sync + upload' : 'local sync';
      let approvalState = '';
      if (exists && mode === 'sync + upload') {
        try { approvedAutoPush(); approvalState = ', approved'; } catch { approvalState = ', approval paused'; }
      }
      log(`launchd agent ${LABEL}: ${exists ? 'installed' : 'not installed'}, ${loaded ? 'loaded' : 'not loaded'}${exists ? `, ${mode}${approvalState}, ${installedLaunchdInterval(installedBody)}` : ''} (${path})${runStatus()}`);
      return 0;
    }
    if (sub === 'install') {
      const body = launchdPlist(node, runtime, tmxHome(), wantPush, envHome, interval), before = exists ? readFileSync(path, 'utf8') : '';
      log(`Will copy the current CLI to ${runtime} and run ${wantPush ? 'sync + upload' : 'local sync'} ${INTERVAL_DESCRIPTION[interval]}. Scheduler change:\n${lineDiff(before, body)}`);
      if (!(opts.yes || await confirm('Install?'))) { log('Nothing changed. Re-run with --yes to apply.'); return 1; }
      if (approval) { const fresh = loadConfig(); if (!fresh.site.token || checkedPushSite(fresh.site.url) !== approval.url || tokenHash(fresh.site.token) !== approval.tokenHash || (fresh.site.granularity ?? 'hour') !== approval.granularity) throw new SiteError('Link or granularity changed during confirmation. Re-run `schedule install --push`.'); }
      if (exists) {
        const loaded = spawnSync('launchctl', ['print', `gui/${uid}/${LABEL}`], { stdio: 'ignore' }).status === 0;
        if (loaded) {
          const stop = spawnSync('launchctl', ['bootout', `gui/${uid}`, path], { encoding: 'utf8' });
          if (stop.status !== 0) { saveApproval(undefined); log(`Could not unload existing agent: ${(stop.stderr || stop.error?.message || 'launchctl failed').trim()}`); return 1; }
        }
      }
      snapshotRuntime();
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, body, { mode: 0o600 }); chmodSync(path, 0o600);
      saveApproval(approval);
      const r = spawnSync('launchctl', ['bootstrap', `gui/${uid}`, path], { encoding: 'utf8' });
      if (r.status !== 0) { log(`Installed but not loaded: ${(r.stderr || r.error?.message || 'launchctl failed').trim()}`); return 1; }
      log(`Installed and loaded ${path}`); return 0;
    }
    if (sub === 'uninstall') {
      if (!exists) { saveApproval(undefined); log('Not installed; upload approval revoked.'); return 0; }
      if (!(opts.yes || await confirm(`Unload and remove ${path}?`))) { log('Nothing changed.'); return 1; }
      const loaded = spawnSync('launchctl', ['print', `gui/${uid}/${LABEL}`], { stdio: 'ignore' }).status === 0;
      if (loaded) {
        const stop = spawnSync('launchctl', ['bootout', `gui/${uid}`, path], { encoding: 'utf8' });
        if (stop.status !== 0) { saveApproval(undefined); log(`Upload approval revoked, but could not unload agent: ${(stop.stderr || stop.error?.message || 'launchctl failed').trim()}`); return 1; }
      }
      rmSync(path, { force: true }); saveApproval(undefined);
      log(`Removed ${path}`); return 0;
    }
  } else if (process.platform === 'linux') {
    const current = readCrontab(), lines = current.split('\n'), has = lines.some(l => l.endsWith(MARK));
    if (sub === 'status' || sub === undefined) { const installed = lines.find(l => l.endsWith(MARK)) || ''; log(`cron entry: ${has ? 'installed' : 'not installed'}${has ? `${installed.includes('scheduled-run --push') ? ', sync + upload' : ', local sync'}, ${installedCronInterval(installed)}` : ''}${runStatus()}`); return 0; }
    if (sub !== 'install' && sub !== 'uninstall') { log('Usage: schedule install [--interval 30m|1h|1d|1w] [--push] [--yes]; schedule status|uninstall [--yes]'); return 1; }
    if (sub === 'uninstall' && !has) { saveApproval(undefined); log('Not installed; upload approval revoked.'); return 0; }
    const kept = lines.filter(l => !l.endsWith(MARK)).filter(Boolean);
    const next = kept.join('\n') + (kept.length ? '\n' : '') + (sub === 'install' ? cronLine(node, runtime, envHome, wantPush, interval) + '\n' : '');
    if (sub === 'install') log(`Will run ${wantPush ? 'sync + upload' : 'local sync'} ${INTERVAL_DESCRIPTION[interval]}.`);
    log('crontab change:\n' + lineDiff(current, next));
    if (!(opts.yes || await confirm('Apply?'))) { log('Nothing changed.'); return 1; }
    if (approval) { const fresh = loadConfig(); if (!fresh.site.token || checkedPushSite(fresh.site.url) !== approval.url || tokenHash(fresh.site.token) !== approval.tokenHash || (fresh.site.granularity ?? 'hour') !== approval.granularity) throw new SiteError('Link or granularity changed during confirmation. Re-run `schedule install --push`.'); }
    if (sub === 'install') snapshotRuntime();
    writeCrontab(next); saveApproval(approval);
    log(sub === 'install' ? 'Installed cron entry.' : 'Removed cron entry.'); return 0;
  }
  log('Usage: schedule install [--interval 30m|1h|1d|1w] [--push] [--yes]; schedule status|uninstall [--yes] (macOS or Linux)'); return 1;
}
