import { randomUUID } from 'node:crypto';
import { files } from './paths.js';
import { readJson, writeJsonAtomic, isFile } from './fsutil.js';
import { normalizePlans, type Plans } from './plans.js';
import type { SourceName } from './types.js';

export const DEFAULT_SITE = 'https://tokenmaxxing.fyi';

export const GRANULARITIES = ['hour', 'day', 'week'] as const;
export type Granularity = (typeof GRANULARITIES)[number];
export function isGranularity(s: string): s is Granularity {
  return (GRANULARITIES as readonly string[]).includes(s);
}
export const GRANULARITY_ADVERB: Record<Granularity, string> = {
  hour: 'hourly',
  day: 'daily',
  week: 'weekly',
};

export interface SourceConfig {
  enabled: boolean;
  paths: string[];
}

export interface Config {
  version: 1;
  deviceId: string;
  /** Incremented whenever a local source root is added. */
  sourceRevision?: number;
  sources: Record<SourceName, SourceConfig>;
  /** Per provider a list of plan lines. The legacy `{claude:"max-20x"}` form is normalised on load. */
  plans: Plans;
  site: {
    url: string;
    token?: string;
    handle?: string;
    lastPushedTs?: string;
    /** How coarse uploaded rows are. Coarser hides working hours. Default hour. */
    granularity?: Granularity;
    /** Granularity of the rows currently on the site for this device. */
    lastPushedGranularity?: Granularity;
    /** Full replacement remains pending until every batch succeeds. */
    replacePending?: boolean;
    /** Full upsert stays pending until this source revision is synced and acknowledged. */
    pendingSourceBackfillRevision?: number;
    /**
     * Where an interrupted replacement or source backfill continues: every row before the period
     * starting at `ts` was acknowledged, with no row rejected, by this site and linked token.
     */
    pushProgress?: { ts: string; granularity: Granularity; replace: boolean; sourceRevision?: number; url: string; tokenHash: string };
    /** Explicit unattended-upload approval, bound to one site and linked account token. */
    autoPush?: { url: string; tokenHash: string; granularity: Granularity };
  };
}

export function defaultConfig(): Config {
  return {
    version: 1,
    deviceId: randomUUID(),
    sources: {
      claude: { enabled: false, paths: [] },
      codex: { enabled: false, paths: [] },
      gemini: { enabled: false, paths: [] },
      cursor: { enabled: false, paths: [] },
    },
    plans: {},
    site: { url: DEFAULT_SITE },
  };
}

export function configExists(): boolean {
  return isFile(files.config());
}

const invalidGranularities = new WeakMap<Config, string>();

export function invalidConfiguredGranularity(cfg: Config): string | undefined {
  return invalidGranularities.get(cfg);
}

export function loadConfig(): Config {
  const base = defaultConfig();
  const raw = readJson<Partial<Config> | null>(files.config(), null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const rawSite: Partial<Config['site']> =
    raw.site && typeof raw.site === 'object' && !Array.isArray(raw.site) ? raw.site : {};
  const hasRawGranularity = rawSite.granularity !== undefined && rawSite.granularity !== null;
  const validGranularity = typeof rawSite.granularity === 'string' && isGranularity(rawSite.granularity);
  const site: Config['site'] = {
    ...base.site,
    ...rawSite,
    url: typeof rawSite.url === 'string' && rawSite.url ? rawSite.url : base.site.url,
    granularity: validGranularity ? (rawSite.granularity as Granularity) : undefined,
    lastPushedGranularity:
      typeof rawSite.lastPushedGranularity === 'string' && isGranularity(rawSite.lastPushedGranularity)
        ? rawSite.lastPushedGranularity
        : undefined,
  };
  const rawSources: Partial<Config['sources']> =
    raw.sources && typeof raw.sources === 'object' && !Array.isArray(raw.sources) ? raw.sources : {};
  const cfg: Config = {
    ...base,
    ...raw,
    version: 1,
    deviceId: typeof raw.deviceId === 'string' && raw.deviceId ? raw.deviceId : base.deviceId,
    sources: { ...base.sources, ...rawSources },
    plans: normalizePlans(raw.plans),
    site,
  };
  if (hasRawGranularity && !validGranularity) {
    invalidGranularities.set(cfg, String(rawSite.granularity));
  }
  return cfg;
}

export function saveConfig(cfg: Config): void {
  if (cfg.site.granularity !== undefined && isGranularity(cfg.site.granularity)) {
    invalidGranularities.delete(cfg);
  }
  const bad = cfg.site.granularity === undefined ? invalidGranularities.get(cfg) : undefined;
  const out = bad !== undefined ? { ...cfg, site: { ...cfg.site, granularity: bad } } : cfg;
  writeJsonAtomic(files.config(), out, true, { mode: 0o600, dirMode: 0o700 });
}

/** Site URL precedence: --site flag > TOKENMAXXING_SITE env > config.site.url > default. */
export function siteUrl(cfg: Config, flag?: string): string {
  const raw = flag || process.env.TOKENMAXXING_SITE || cfg.site.url || DEFAULT_SITE;
  return raw.replace(/\/+$/, '');
}
