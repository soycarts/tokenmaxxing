import { readFileSync } from 'node:fs';
import type { Bucket } from '../types.js';

export const SNAPSHOT_DATE = '2026-09-22';

/** USD per token. */
export interface Rates {
  input: number;
  cache_read: number;
  cache_write_5m: number;
  cache_write_1h: number;
  output: number;
}

type Json = Record<string, any>;
let litellm: Json | undefined;
let modelsdev: Json | undefined;
let overrides: Json | undefined;

function load(name: string): Json {
  return JSON.parse(readFileSync(new URL(`./${name}`, import.meta.url), 'utf8'));
}

function tables() {
  litellm ??= load('litellm.snapshot.json');
  modelsdev ??= load('modelsdev.snapshot.json');
  overrides ??= load('overrides.json');
  return { litellm: litellm!, modelsdev: modelsdev!, overrides: overrides! };
}

/** Test hook: replace the bundled tables (pass `undefined` to reload the bundled one). */
export function _setTables(t: { litellm?: Json; modelsdev?: Json; overrides?: Json }): void {
  if ('litellm' in t) litellm = t.litellm;
  if ('modelsdev' in t) modelsdev = t.modelsdev;
  if ('overrides' in t) overrides = t.overrides;
  cache.clear();
  normIndex = undefined;
  zeroCanon = undefined;
  pinnedCanon = undefined;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Note for a model that upstream lists at $0 input and $0 output: that is not a price, so it is unpriced. */
export const ZERO_UPSTREAM_NOTE = 'listed at $0 upstream';

const zeroLitellm = (e: any): boolean => !!e && e.input_cost_per_token === 0 && e.output_cost_per_token === 0;
const zeroModelsdev = (e: any): boolean => !!e?.cost && e.cost.input === 0 && e.cost.output === 0;

function fromLitellm(e: any): Rates | null {
  if (!e || !isNum(e.input_cost_per_token) || !isNum(e.output_cost_per_token) || zeroLitellm(e)) return null;
  const input = e.input_cost_per_token;
  const w5 = isNum(e.cache_creation_input_token_cost) ? e.cache_creation_input_token_cost : input;
  return {
    input,
    cache_read: isNum(e.cache_read_input_token_cost) ? e.cache_read_input_token_cost : input,
    cache_write_5m: w5,
    cache_write_1h: isNum(e.cache_creation_input_token_cost_above_1hr) ? e.cache_creation_input_token_cost_above_1hr : w5,
    output: e.output_cost_per_token,
  };
}

function fromModelsdev(provider: string, e: any): Rates | null {
  const c = e?.cost;
  if (!c || !isNum(c.input) || !isNum(c.output) || zeroModelsdev(e)) return null;
  const input = c.input / 1e6;
  const write = isNum(c.cache_write) ? c.cache_write / 1e6 : input;
  return {
    input,
    cache_read: isNum(c.cache_read) ? c.cache_read / 1e6 : input,
    cache_write_5m: write,
    cache_write_1h: provider === 'anthropic' ? write * 1.6 : write,
    output: c.output / 1e6,
  };
}

/**
 * overrides.json: `{ "<model>": { input, output, cache_read?, cache_write_5m?, cache_write_1h? } }` in USD per MILLION tokens,
 * or `{ "<model>": { "unpriced": "<note>" } }` to pin a model as unpriced with a note.
 */
function fromOverride(e: any): Rates | null {
  if (!e || !isNum(e.input) || !isNum(e.output)) return null;
  const input = e.input / 1e6;
  const w5 = isNum(e.cache_write_5m) ? e.cache_write_5m / 1e6 : input;
  return {
    input,
    cache_read: isNum(e.cache_read) ? e.cache_read / 1e6 : input,
    cache_write_5m: w5,
    cache_write_1h: isNum(e.cache_write_1h) ? e.cache_write_1h / 1e6 : w5,
    output: e.output / 1e6,
  };
}

function modelsdevExact(id: string): Rates | null {
  const md = tables().modelsdev;
  for (const provider of Object.keys(md)) {
    const e = md[provider]?.models?.[id];
    const r = e && fromModelsdev(provider, e);
    if (r) return r;
  }
  return null;
}

const BEDROCK_PREFIX = /^(?:(?:global|us-gov|[a-z]{2,4})\.)?(?:anthropic|openai|google|meta|amazon)\./;
/** Regional Bedrock inference profiles carry a surcharge (e.g. +10% on us.*); prefer standard/global keys for aliases. */
const REGIONAL_BEDROCK = /^(?:us-gov|(?:us|eu|ap|apac|au|jp|ca|sa|me|af|il))\.(?:anthropic|openai|google|meta|amazon)\./i;

/** lowercase, strip provider prefix (anthropic/…, us.anthropic.…, global.openai.…), bedrock `-v1:0` and date suffixes. */
export function normalize(model: string): string {
  let m = model.trim().toLowerCase();
  m = m.replace(/^.*\//, '');
  m = m.replace(BEDROCK_PREFIX, '');
  m = m.replace(/-v\d+(?::\d+)?$/, '');
  m = m.replace(/[-@]\d{8}$/, '').replace(/-\d{4}-\d{2}-\d{2}$/, '');
  return m;
}

/** Canonical form for fuzzy matching: normalised, with version dots as dashes (claude-opus-5.5 == claude-opus-5-5). */
export function canon(model: string): string {
  return normalize(model).replace(/(\d)\.(\d)/g, '$1-$2');
}

/** Candidate ids to try as exact keys, most specific first. */
export function candidates(model: string): string[] {
  const out = new Set<string>();
  for (const s of [model.trim().toLowerCase(), normalize(model)]) {
    out.add(s);
    out.add(s.replace(/(\d)-(\d)/g, '$1.$2'));
    out.add(s.replace(/(\d)\.(\d)/g, '$1-$2'));
  }
  return [...out];
}

const byAliasPriority = (a: string, b: string): number => {
  const ra = REGIONAL_BEDROCK.test(a) ? 1 : 0;
  const rb = REGIONAL_BEDROCK.test(b) ? 1 : 0;
  return ra - rb || a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
};

let normIndex: Map<string, Rates> | undefined;
let zeroCanon: Set<string> | undefined;
let pinnedCanon: Map<string, string> | undefined;

function buildCanonIndex(): void {
  if (normIndex) return;
  normIndex = new Map();
  zeroCanon = new Set();
  pinnedCanon = new Map();
  const { litellm: ll, modelsdev: md, overrides: ov } = tables();

  // 1. Overrides (highest precedence, including unpriced pins).
  for (const k of Object.keys(ov).sort(byAliasPriority)) {
    const e = ov[k];
    const c = canon(k);
    if (e && typeof e.unpriced === 'string') {
      if (!pinnedCanon.has(c)) pinnedCanon.set(c, e.unpriced);
      continue;
    }
    const r = fromOverride(e);
    if (r && !normIndex.has(c)) normIndex.set(c, r);
  }

  // 2. LiteLLM (standard/global keys before regional Bedrock surcharge variants, then shortest id).
  for (const k of Object.keys(ll).sort(byAliasPriority)) {
    if (k === 'sample_spec') continue;
    const c = canon(k);
    if (zeroLitellm(ll[k])) {
      zeroCanon.add(c);
      continue;
    }
    if (pinnedCanon.has(c) || normIndex.has(c)) continue;
    const r = fromLitellm(ll[k]);
    if (r) normIndex.set(c, r);
  }

  // 3. models.dev (fills in canonical ids not covered by overrides or LiteLLM).
  const mdEntries: Array<{ id: string; provider: string; entry: any }> = [];
  for (const provider of Object.keys(md)) {
    for (const [id, entry] of Object.entries(md[provider]?.models ?? {})) {
      mdEntries.push({ id, provider, entry });
    }
  }
  mdEntries.sort((a, b) => byAliasPriority(a.id, b.id));
  for (const { id, provider, entry } of mdEntries) {
    const c = canon(id);
    if (zeroModelsdev(entry)) {
      zeroCanon.add(c);
      continue;
    }
    if (pinnedCanon.has(c) || normIndex.has(c)) continue;
    const r = fromModelsdev(provider, entry);
    if (r) normIndex.set(c, r);
  }
}

/** True when some lookup step for this model hit an upstream entry listed at $0 input and $0 output. */
function listedAtZero(model: string): boolean {
  const { litellm: ll, modelsdev: md } = tables();
  for (const c of [model, ...candidates(model)]) {
    if (zeroLitellm(ll[c])) return true;
    for (const provider of Object.keys(md)) if (zeroModelsdev(md[provider]?.models?.[c])) return true;
  }
  buildCanonIndex();
  return zeroCanon!.has(canon(model));
}

const cache = new Map<string, Rates | null>();

/** Rates for a model in USD/token, or null when unknown (reported as unpriced, never $0). */
export function resolve(model: string): Rates | null {
  if (cache.has(model)) return cache.get(model)!;
  const r = resolveUncached(model);
  cache.set(model, r);
  return r;
}

/**
 * Why an unpriced model is unpriced, when we know: the note of an `unpriced` pin in overrides.json (bundled
 * models with no list price), or ZERO_UPSTREAM_NOTE when upstream lists it at $0/$0 and nothing else prices it.
 */
export function unpricedNote(model: string): string | undefined {
  const ov = tables().overrides;
  const e = ov[model];
  if (e && typeof e.unpriced === 'string') return e.unpriced;
  if (resolve(model) !== null) return undefined;
  for (const c of candidates(model)) {
    if (ov[c] && typeof ov[c].unpriced === 'string') return ov[c].unpriced;
  }
  buildCanonIndex();
  const pinned = pinnedCanon!.get(canon(model));
  if (pinned !== undefined) return pinned;
  return listedAtZero(model) ? ZERO_UPSTREAM_NOTE : undefined;
}

function resolveUncached(model: string): Rates | null {
  const { litellm: ll, overrides: ov } = tables();
  if (ov[model]) {
    if (typeof ov[model].unpriced === 'string') return null; // pinned unpriced: never fuzzy-match a price
    const r = fromOverride(ov[model]);
    if (r) return r;
  }
  let r = fromLitellm(ll[model]);
  if (r) return r;
  r = modelsdevExact(model);
  if (r) return r;
  for (const c of candidates(model)) {
    if (ov[c] && typeof ov[c].unpriced === 'string') return null;
    r = fromOverride(ov[c]) ?? fromLitellm(ll[c]) ?? modelsdevExact(c);
    if (r) return r;
  }
  buildCanonIndex();
  const c = canon(model);
  if (pinnedCanon!.has(c)) return null;
  return normIndex!.get(c) ?? null;
}

export function cost(b: Pick<Bucket, 'input' | 'cache_read' | 'cache_write_5m' | 'cache_write_1h' | 'output'>, rates: Rates): number {
  return (
    b.input * rates.input +
    b.cache_read * rates.cache_read +
    b.cache_write_5m * rates.cache_write_5m +
    b.cache_write_1h * rates.cache_write_1h +
    b.output * rates.output
  );
}
