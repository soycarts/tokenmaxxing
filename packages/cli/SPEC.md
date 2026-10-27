# tokenmaxxing-cli — SPEC (binding)

npm package `tokenmaxxing-cli`, bin `tokenmaxxing`. Run as `npx tokenmaxxing-cli@latest <cmd>`.
(The bare `tokenmaxxing` npm name is taken by an unrelated account-switcher; never depend on it.)

## Non-negotiables

- **Zero runtime dependencies.** Node ≥ 20. TypeScript source in `src/`, compiled by `tsc` to `dist/` (ESM). Only devDependencies: `typescript`, `@types/node`.
- **Never reads credentials.** No Keychain, no `~/.claude/.credentials.json`, no `~/.codex/auth.json`, no `state.vscdb`, no JWTs, no provider API calls. A test greps `src/` for `Keychain|credentials|auth.json|state.vscdb|accessToken|api2.cursor|cursor.com` and fails on any hit.
- **Never edits another tool's config** unless the user runs `tokenmaxxing hook install` explicitly.
- **No telemetry.** Only linked uploads transmit bucket rows. Manual `push` is opt-in; unattended uploads require an explicit `schedule install --push` approval.
- **Never silently price at $0.** Unknown models are reported as `unpriced` and listed.
- Every parser is one file under `src/parsers/` with fixture-based tests under `test/`. Fixtures are redacted copies of real logs (see "Fixtures").

## Commands

```
tokenmaxxing init                # detect tools, write ~/.tokenmaxxing/config.json, run first sync, print report
tokenmaxxing sync                # incremental parse of all detected sources → buckets
tokenmaxxing sources list        # inspect configured local log roots without credentials
tokenmaxxing sources add claude <root> # add a Claude config root with projects/; no sync or upload
tokenmaxxing report [--since 7d|30d|YYYY-MM-DD] [--json] [--by model|source|day]
tokenmaxxing plan set <provider> <plan> [xN]    # replace the provider's lines with this one; e.g. plan set claude max-20x x5
tokenmaxxing plan add <provider> <plan> [xN]    # add a line (or add N to an existing line); plan add openai custom 100 "Codex $100"
tokenmaxxing plan remove <provider> [<plan>]    # remove one line, or every line for the provider
tokenmaxxing plan set <provider> none           # clear the provider
tokenmaxxing plan list
tokenmaxxing verify [--since 30d]         # compare Claude totals with `ccusage` if installed
tokenmaxxing link                         # prints URL; user opens it and signs in; CLI polls; stores token
tokenmaxxing push [--all] [--granularity hour|day|week]   # upload bucket rows (opt-in); prints exactly what is sent
tokenmaxxing granularity set hour|day|week                 # how coarse uploaded rows are (default hour); stored in config
tokenmaxxing hook install|uninstall|status # OPT-IN Claude Code Stop hook + Codex notify hook that runs `sync`
tokenmaxxing schedule install [--interval 30m|1h|1d|1w] [--push] [--yes]
tokenmaxxing schedule status|uninstall [--yes]             # local sync by default; --push also uploads
tokenmaxxing doctor                       # paths found, files scanned, cursor state, pricing snapshot date
tokenmaxxing --version
```

`init` is the only thing the onboarding prompt needs. It must finish in one command with no questions, and end by printing the report and the one-liner `Next: tokenmaxxing plan set <provider> <plan>  (for ROI)  ·  tokenmaxxing link  (to publish)`.

## Storage (`~/.tokenmaxxing/`, override with `TOKENMAXXING_HOME`)

- `config.json` — `{ version, deviceId (uuid v4, generated once), sources: {claude:{enabled,paths:[]},codex:{...},gemini:{...},cursor:{...}}, plans: {claude:[{plan:"max-20x",qty:5},{plan:"pro",qty:1}],openai:[{plan:"custom",label:"Codex $100",monthly:100,qty:1}],...} (see Plans), site: {url:"https://tokenmaxxing.fyi", token?:string, handle?:string} }`
- `buckets.jsonl` — append-only rows, one per (hour, source, model). Row schema:
  ```
  { "v":1, "ts":"2026-09-22T13:00:00Z", "source":"claude|codex|gemini|cursor", "model":"claude-opus-5-5",
    "input":0, "cache_read":0, "cache_write_5m":0, "cache_write_1h":0, "output":0, "reasoning":0,
    "requests":0, "conversations":0 }
  ```
  `sync` recomputes affected hours and appends a **replacement** row; the reader keeps the last row per key (ts,source,model). Periodically compact (rewrite keeping last per key) when file > 5MB (and it holds superseded rows). A `sync.lock` file (stale after 10 min) keeps concurrent hook/schedule syncs from double-counting.
- `cursors.json` — per source: per-file `{ size, mtimeMs, offset }` plus dedup sets (bounded, see parsers).
- `sources add claude <root>` validates an existing `projects/` directory, compares its real path with
  configured Claude roots, and appends only a distinct root. It preserves existing source settings,
  plans, site link, device ID and cursor paths. `sources list` prints saved source paths and enabled state.
  Parsing skips later roots whose `projects/` real path matches an earlier root. Usage is aggregated by
  source and model; account identities are neither read nor stored. Adding a root increments a source
  revision, records a pending historical backfill, and clears the upload high-water mark for older
  installed schedulers. Sync records the revision it parsed only after the cursor and bucket writes
  complete. While a backfill is pending, sync fails if a configured Claude root or transcript cannot
  be read, leaving the revision pending. A current CLI push refuses a pending backfill until that
  revision has synced, then sends
  all local rows as idempotent upserts (not `replaceDevice`); it clears the pending marker only after
  every batch is acknowledged without rejection, including valid rejected-row indices. A root added
  during an older sync or push remains
  pending for the next run. Existing schedules need reinstalling to use the current backfill guard.
- `cache/` — nothing in v1 (pricing is bundled).

## Parsers

Each exports `parse(ctx): Promise<Bucket[]>` where ctx gives paths, cursors, and a `dedup` set. All parse incrementally from the stored byte offset; if a file shrank, reparse from 0. Unknown/garbled JSON lines are skipped and counted in doctor output.

### claude (`src/parsers/claude.ts`)
- Roots: `CLAUDE_CONFIG_DIR` (comma-separated, each must contain `projects/`), else `~/.config/claude`, `~/.claude`. Files: `projects/**/*.jsonl` including `**/subagents/*.jsonl`.
- Usage lines: `type=="assistant"` with `message.usage`. Confirmed real shape:
  ```
  top: cwd, isSidechain, message, parentUuid, requestId, sessionId, timestamp, type, uuid, version
  message: id, model, role, usage:{ input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens,
           cache_creation:{ ephemeral_5m_input_tokens, ephemeral_1h_input_tokens }, service_tier, speed, iterations:[...] }
  ```
- Map: input←input_tokens, cache_read←cache_read_input_tokens, cache_write_5m←cache_creation.ephemeral_5m_input_tokens, cache_write_1h←cache_creation.ephemeral_1h_input_tokens. If `cache_creation` absent, cache_write_5m←cache_creation_input_tokens. If `cache_creation` is present but 5m+1h ≠ `cache_creation_input_tokens` (seen on model-fallback responses, where the split describes the first iteration and the totals the last), `cache_creation_input_tokens` is the total and the split's 5m/1h ratio is applied to it (keeps token totals equal to ccusage). output←output_tokens. reasoning←0 (Claude does not report it separately; do NOT subtract). requests←1.
- Skip lines where `message.model` is `<synthetic>` or missing, or usage is all zeros.
- **Dedup key** = `${message.id}:${requestId ?? ''}`. On a repeat key, **replace** the earlier contribution when the new line's total tokens (input+cache_read+cache_write_5m+cache_write_1h+output) is larger, otherwise ignore the line; the hour bucket and model are the ones from the line that wins, and the replaced contribution is subtracted from its hour (requests stay 1 per key). Reason: Claude Code writes one API message as several lines (thinking / text / tool_use blocks) sharing `message.id` and `requestId`, and later lines carry the cumulative usage for the whole message, so the largest total is the billed usage. This diverges from ccusage (which keeps the first line and so undercounts output) **by design**. Keep a bounded Set (last 200k keys, LRU by insertion) in `cursors.json`, plus the full contribution (hour, model, token counts) for the most recent 10k keys so a message split across two syncs, or repeated in a later file, can still be replaced; a repeat of an older key whose contribution is no longer kept is ignored. Messages without `message.id` are not deduped. Same message.id appearing in a subagent file AND the parent counts once.
- conversations: count `type=="user"` lines whose `message.content` is a string or contains a text block, deduped by `uuid` (bounded 200k set in `cursors.json`), excluding files under `/subagents/`. Each is attributed to the model of the next assistant usage line in the same file (held in the file cursor until one arrives).
- Hour bucket from `timestamp` (UTC, floor to hour).

### codex (`src/parsers/codex.ts`)
- Root: `${CODEX_HOME:-~/.codex}`. Files: `sessions/**/rollout-*.jsonl` and `archived_sessions/rollout-*.jsonl`. File cursors are keyed by basename (rollout names embed the session uuid), so a session moved from `sessions/` to `archived_sessions/` is not re-read; the fallback path's last cumulative total, the current model and the last `root_turn_id` are stored in the file cursor.
- Model attribution: track the latest `turn_context.payload.model` seen in the file (e.g. `gpt-6-astra`, `gpt-5.1-codex-max`); attribute subsequent usage to it. If none yet, use `session_meta.payload.model` if present, else `"unknown-codex"`.
- **Primary**: `type=="token_usage_record"` lines (present in 2026 logs). `payload.usage` = per-response delta: `{input_tokens, cached_input_tokens, cache_write_input_tokens, output_tokens, reasoning_output_tokens, total_tokens}`. Dedup by `payload.response_id`. Note `input_tokens` INCLUDES `cached_input_tokens` (see real sample: input 50414, cached 37760). So: input←input_tokens − cached_input_tokens; cache_read←cached_input_tokens; cache_write_5m←cache_write_input_tokens; output←output_tokens (already includes reasoning); reasoning←reasoning_output_tokens (informational, NOT priced separately).
- **Fallback** (older logs with no `token_usage_record`): `type=="event_msg"`, `payload.type=="token_count"`, `payload.info.total_token_usage` is cumulative per session → emit delta vs previous cumulative for that file; ignore lines with `info: null`. Same field mapping. Never use both paths for the same file: if a file has any `token_usage_record`, ignore its `token_count` events.
- Hour bucket from top-level `timestamp`.
- conversations: count `turn_context` lines with a new `root_turn_id` (2025 logs have none, so they report 0).

### gemini (`src/parsers/gemini.ts`) — best effort, no local data on dev machine
- Files: `~/.gemini/tmp/*/chats/*.json`. Each file: `{ messages:[{ role, tokens:{input,cached,output,tool,thoughts}, timestamp?, model? }] }`.
- Map: input←input − cached, cache_read←cached, output←output + tool + thoughts, reasoning←thoughts (informational; thoughts are priced as output). Dedup per file by message index (store count parsed per file). Model from message.model else `"gemini-unknown"`. `role` falls back to `type` (the real Gemini CLI writes `type: "user"|"gemini"`); message timestamp falls back to the file's `lastUpdated`/`startTime`, then mtime.
- If the directory is missing, the source is simply disabled by `init`.

### cursor (`src/parsers/cursor.ts`) — activity only, no tokens
- `~/.cursor/ai-tracking/ai-code-tracking.db` has no token counts (verified). v1 reads nothing from it; `init` reports Cursor as "detected — token counts not available locally; Cursor is excluded from totals". Leave the file and a TODO. Do not add a sqlite dependency.

## Pricing (`src/pricing/`)

- Bundled snapshots: `litellm.snapshot.json` (trimmed, see `update-pricing.mjs` below; has `cache_creation_input_token_cost_above_1hr`) and `modelsdev.snapshot.json` (`{openai|anthropic|google:{models:{id:{cost:{input,output,cache_read,cache_write}}}}}`, per-million USD). Both already in the repo. Add `overrides.json` (empty object initially) and `SNAPSHOT_DATE` constant = 2026-09-22.
- `resolve(model): Rates | null` → `{ input, cache_read, cache_write_5m, cache_write_1h, output }` in USD per token. Order: overrides → LiteLLM exact → models.dev exact (across providers) → normalised match (lowercase; strip date suffix `-20250101`; try `claude-opus-5-5` ↔ `claude-opus-5.5`; strip provider prefix) → null.
- **Listed at $0 upstream = unpriced.** A LiteLLM or models.dev entry whose input and output rates are both 0 is not a price: every lookup step (exact, candidates, normalised match) skips it, so the model resolves through any other entry that does price it, and otherwise is `null` with the note `listed at $0 upstream` (shown like an override's unpriced note). An override with a real price still wins. `apps/web/scripts/seed-prices.mjs` applies the same rule (no row, and any stale row is deleted).
- LiteLLM mapping: input←input_cost_per_token, cache_read←cache_read_input_token_cost ?? input, cache_write_5m←cache_creation_input_token_cost ?? input, cache_write_1h←cache_creation_input_token_cost_above_1hr ?? cache_write_5m, output←output_cost_per_token.
- `overrides.json`: `{ "<model>": { input, output, cache_read?, cache_write_5m?, cache_write_1h? } }` in USD per **million** tokens; missing cache fields fall back as for models.dev. An entry `{ "unpriced": "<note>" }` pins a model as unpriced (resolution stops; it is never priced by a fuzzy match) and the note is shown next to it in the report's unpriced list and in `--json` `unpriced[].note`. Only models with no public list price get such a note; never invent prices. A priced override is only for a vendor price change that LiteLLM/models.dev have not picked up yet: it must carry `source` (https URL of the vendor pricing page or announcement) and `added` (YYYY-MM-DD), both ignored by pricing, and is deleted once upstream matches (`pricing-diff.mjs` lists overrides that upstream now matches). See `docs/PRICING.md`. v1 ships `codex-auto-review` ("bundled reviewer, no list price") and `gpt-reserve` ("bundled with Codex, no list price"). models.dev: divide by 1e6; cache_write_1h = cache_write × 1.6 for anthropic (matches Anthropic's published 1h premium), = cache_write otherwise; missing cache_read → input; missing cache_write → input.
- `cost(bucket, rates)` = Σ tokens×rate over input, cache_read, cache_write_5m, cache_write_1h, output. Reasoning is never priced separately (Codex and Claude include it in output; Gemini's `thoughts` are added to output by the parser).
- Sanity test: for `claude-fable-5-1` with tokens (input 21721, output 513976, cache_write_5m 3570946, cache_read 221663704) cost must equal 125.97 ± 0.01 (matches ccusage) **at its 2026-09-22 LiteLLM rates, supplied as an inline fixture table** ($10 input, $0.25 cache read, $12.50 5m write, $20 1h write, $50 output per M), so the test checks the mapping and the math and a legitimate upstream price change never fails it. Same tokens with cache_write_1h instead of 5m must be higher, both on the fixture and on the bundled snapshot (a structural invariant of Anthropic pricing, not a price level). No test asserts a live snapshot price or a literal `SNAPSHOT_DATE`.
- `scripts/update-pricing.mjs` re-fetches both upstreams into the snapshots (dev/CI only, never at runtime). LiteLLM entries are kept for the providers the parsers can emit ids for, with every `*_cost*` field plus `litellm_provider`, `mode`, `max_input_tokens`, `max_output_tokens`, `deprecation_date`. An in-scope id that upstream drops (LiteLLM deletes retired models) is carried over from the bundled snapshot with `retained_since: <date>`, so historical usage stays priced. `SNAPSHOT_DATE` is bumped only when a snapshot file actually changes (it is the date the bundled prices last changed). `--check` exits 1 when upstream differs; `--out <dir>` writes the fresh snapshots elsewhere.
- `scripts/pricing-diff.mjs [base] [head]` (git refs or directories; default HEAD vs working tree) prints a markdown table of effective rate changes, additions and removals for the ids the parsers can emit; `--fail-on-change` exits 1 when there are any. The daily `.github/workflows/pricing.yml` runs the refresh and opens a PR with that table; see `docs/PRICING.md`.

## Plans (`src/plans.json`)

Consumer/prosumer monthly prices, refreshed 2026-09-22 (sources and date in `src/plans.md`; `apps/web/lib/plans.ts` and SQL `plan_price_usd()` mirror this table, and a web test fails if they drift):
```
claude:  pro 20 · max-5x 100 · max-20x 200 · team-standard 25 · team-premium 125
openai:  go 8 · plus 20 · pro-100 100 · pro 200 · business 25     (ChatGPT plans; Codex is included in Plus/Pro/Business)
cursor:  pro 20 · pro-plus 60 · ultra 200 · teams 40
google:  ai-plus 4.99 · ai-pro 19.99 · ai-ultra-100 99.99 · ai-ultra 199.99
```
Existing ids keep their meaning (`openai/pro` is the $200 tier). Provider ↔ source: claude→claude, openai→codex, cursor→cursor, google→gemini.

People hold several plans from one vendor, so `config.plans` holds, per provider, a list of **lines**:
```json
{ "claude": [ { "plan": "max-20x", "qty": 5 }, { "plan": "pro", "qty": 1 } ],
  "openai": [ { "plan": "custom", "label": "Codex $100 promo", "monthly": 100, "qty": 1 } ] }
```
- `qty` is an integer 1–99 (absent means 1). Lines with an unknown plan id, a bad qty, or an unknown provider are dropped on read. Duplicate plan ids within a provider merge by summing qty (capped at 99); custom lines merge only when label and monthly both match.
- **Custom lines**: any provider may carry `{ plan: "custom", label, monthly }`, label 1–40 chars (trimmed; empty becomes "Custom"), monthly 0.01–10000 USD (rounded to cents). A custom line costs `monthly × qty` and is shown by its label.
- **Legacy shape stays readable forever**: `{ "claude": "max-20x" }` means `[ { "plan": "max-20x", "qty": 1 } ]`. `loadConfig` normalises both shapes; every write emits the list shape, so an old config migrates on the next `plan`/`init`/`link`/`push` that saves it.
- Monthly cost per provider = Σ price(plan) × qty. ROI for a period = api_equivalent_cost(source, period) ÷ (monthly × period_days ÷ 30.4375). Report shows one line per configured provider and a total line when more than one provider is set.

`plan` command:
- `plan list` prints every provider: `*` marks providers with a plan, then one row per line (`5× max-20x  $200 each  $1,000/mo`, custom lines by label), then the provider's monthly total; then the available plan ids with prices.
- `plan set <provider> <plan> [xN]` replaces the provider's lines with one line (qty N, default 1). `plan set <provider> none|off` clears it.
- `plan add <provider> <plan> [xN]` adds a line, or adds N to the existing line for that plan (error if the result would exceed 99).
- `plan remove <provider> [<plan>]` removes that plan's line, or all lines for the provider. `plan remove <provider> custom [<label>]` removes the custom line with that label (the label is required when there are several).
- Quantity is `x5` (or `×5`) anywhere after the plan, or `--qty 5`. Custom lines: `plan add|set <provider> custom <monthly> [label…] [xN]`, e.g. `plan add openai custom 100 "Codex $100 promo"`.

## Report format (`report`, default `--since 30d`)

`--since Nd` starts at local midnight N days before today and runs to now (so `30d` on 2026-09-22 shows 2026-08-23 → 2026-09-22, like `ccusage --since 20260823`); ROI uses N days. `--since YYYY-MM-DD` starts at that local midnight.

```
tokenmaxxing · last 30 days · 2026-08-23 → 2026-09-22 · pricing snapshot 2026-09-22

SOURCE   MODEL               INPUT     CACHE R     CACHE W    OUTPUT     API-EQUIV
claude   claude-opus-5-5      2.9k     317.5M       8.9M     217.9k      $112.38
claude   claude-fable-5-1     3.8k      37.5M     414.0k     151.0k       $22.14
codex    gpt-6-astra         ...
──────────────────────────────────────────────────────────────────────────────
TOTAL                                                                  $4,476.25

Plans:  claude   5× max-20x + 1× pro   = $1,020/mo   → API-equivalent $17,224.10   → ROI 16.9×
        openai   1× Codex $100         = $100/mo     → API-equivalent $1xx         → ROI 1.2×
        total                          = $1,120/mo   → API-equivalent $17,3xx      → ROI 15.5×
Unpriced models (0 tokens counted toward $): none
```
Numbers formatted with k/M/B; `--json` emits `{ period, rows:[...], totals, plans:[...], unpriced:[...] }`, where each plan entry is `{ provider, source, lines:[{ plan, qty, monthly, label? }], monthly, api_equiv, roi }`: a line's `monthly` is the unit price per seat, the entry's `monthly` is Σ monthly × qty.

## verify

If `ccusage` is on PATH: run `ccusage daily --since YYYYMMDD --json`, then `sync`, and compare per-model input/output/cacheCreation/cacheRead totals with our claude buckets over the same **local** calendar days (ccusage 15.x groups by local date and has no timezone flag; hourly buckets map exactly onto local days in whole-hour time zones), print a table with deltas and a pass/fail at 1% tolerance on input, cache_read and cache_write (per model and in total). Output is shown as an informational line, expected higher than ccusage because tokenmaxxing counts the final usage of multi-line messages (see Dedup key); it does not affect pass/fail. Cost will differ (ccusage prices all cache writes at the 5m rate); print both and say why. If ccusage is missing, say how to install it and exit 0.

## link / push

- `{site}` = `--site URL` flag > `TOKENMAXXING_SITE` env > `config.site.url` (default `https://tokenmaxxing.fyi`). Connection errors and 404s are reported as one-line errors (exit 1), never stack traces.
- `link`: generate 8-char code, print `Open {site}/link?code=XXXX and sign in`, then poll `GET {site}/api/v1/link/{code}` every 3s for up to 5 min (202/204 or a body without `token` = keep polling); on `{ token, handle }` store both in config together with the `site.url` used. (Site side is built separately; stub the poll with a clear error if 404.)
- `push`: send `POST {site}/api/v1/push` with header `Authorization: Bearer <token>` and body `{ v:1, deviceId, rows:[bucket rows since last pushed ts, ≤ 500 per request] }`. The site accepts up to 5000 rows, but the CLI sends at most 500 so a large backfill needs only one server-side upsert chunk per request and stays within the function duration. "Since" is `ts >= lastPushedTs`, so the last pushed hour is re-sent (its row may have been replaced since; the site upserts by (deviceId, ts, source, model)). Print the row count, the date range, the envelope, the row fields and the first row before sending; `--dry-run` prints every request body and sends nothing. Store `lastPushedTs` in config at `site.lastPushedTs` after each successful request. Never send paths, project names, prompts, or anything besides bucket rows (rows are rebuilt from a key whitelist).

### Granularity

`config.site.granularity` ∈ `hour` (default) | `day` | `week`. Before sending, `push` folds the local hourly buckets into the chosen period: `day` → ts = 00:00 UTC of that day, `week` → ts = Monday 00:00 UTC; all counts summed per (period, source, model). The envelope carries `granularity`. When the value differs from `config.site.lastPushedGranularity` (or `--all` is given), the first request carries `replaceDevice: true` so the site drops the device's old rows, and every row is resent; afterwards `lastPushedGranularity` is updated. `lastPushedTs` is stored as the local hourly ts, so incremental pushes re-fold from the period containing it (always resend the whole current period). `granularity set` prints the privacy trade-off in one line.

## hook install (opt-in)

- Claude Code: add to `~/.claude/settings.json` → `hooks.Stop` an entry `{ "matcher": "", "hooks":[{ "type":"command", "command":"npx -y tokenmaxxing-cli sync --quiet" }] }` only if not already present; keep a backup `settings.json.tokenmaxxing.bak`. `uninstall` removes exactly that entry.
- Codex: append `notify = ["npx","-y","tokenmaxxing-cli","sync","--quiet"]` to `~/.codex/config.toml` only if no `notify` key exists; otherwise print instructions instead of editing.
- Print the exact diff before writing and require `--yes` or an interactive `y` (non-interactive without `--yes` changes nothing and exits 1). The Codex `notify` line is inserted before the first `[table]` so it stays a top-level TOML key; `sync` ignores the JSON argument Codex appends. `schedule install` follows the same confirm rule.

### Automatic upload

`schedule install` defaults to `--interval 30m` for compatibility. Users can choose one of four local calendar cadences: `30m` at minutes 0 and 30; `1h` at minute 0; `1d` at local midnight; `1w` at local Monday midnight. Other values, missing values, and `--interval` on `status` or `uninstall` fail before changing scheduler or approval state. launchd uses `StartCalendarInterval` and cron uses matching calendar expressions. Neither starts merely because it is installed or reloaded. launchd may run once on wake after a missed calendar event; cron skips missed events while the machine is off or asleep. `schedule status` reports the installed cadence, including older 30-minute launchd definitions. The cadence is part of the proposed scheduler diff and can be changed by reinstalling.

`schedule install --push` requires an existing link and stores an explicit approval bound to the HTTPS site origin, a hash of the linked account token, and the configured upload granularity. HTTP is allowed only for loopback development. The scheduled command checks all three before sync and before each upload batch; changing site, account, or granularity pauses unattended uploads until reinstallation. `TOKENMAXXING_SITE` overrides are refused for unattended uploads. Ordinary `schedule install` remains local-only and removes upload approval; `schedule uninstall` revokes it.

The scheduler uses an absolute Node executable and a private snapshot of the current built CLI under `~/.tokenmaxxing/scheduled-cli`, never unattended `npx`. Reinstall refreshes this snapshot. No bearer token is placed in process arguments, scheduler definitions, or logs. `schedule status` reports whether the launchd agent is installed, loaded, and in upload mode, plus last run result and time from private `schedule-status.json`; scheduled command failures exit nonzero and write to `schedule.log`. Config writes use private file mode. Authenticated push requests reject redirects and scheduled uploads require a valid accepted/rejected acknowledgement. Concurrent pushes are locked; a replacement spanning batches remains pending until all batches finish.

## Fixtures

Create `test/fixtures/claude/session.jsonl` (≈30 lines), `test/fixtures/claude/subagents/agent-x.jsonl` (with one duplicated message.id from the parent), `test/fixtures/codex/rollout-2026.jsonl` (token_usage_record path, ≥3 records, 2 turn_contexts with different models, 1 duplicate response_id), `test/fixtures/codex/rollout-2025.jsonl` (token_count path, cumulative, includes an `info:null` line), `test/fixtures/gemini/chats/x.json`. Build them from the real files at `~/.claude/projects/-Users-carter-dev/21eedb53-eff7-42d3-83f1-cbfc1b4408bf.jsonl`, the newest `~/.codex/sessions/2026/09/21/rollout-*.jsonl`, and `~/.codex/archived_sessions/rollout-2025-12-16T21-33-31-*.jsonl`, **replacing all message/tool content, cwd, git branch and file paths with placeholders**. Tests use `node --test` via `npm test`. Expected numbers in tests are hand-computed from the fixture.

## Done means

- `npm run build && npm test` green.
- `node dist/cli.js init` on this machine finishes < 60s over 6.4k Claude files + Codex, prints a report whose Claude input/cache totals `verify` confirms within 1% of ccusage for the last 30 days (output is higher by design).
- `npm pack` produces a tarball < 1.5MB with no deps.
- README.md in the package: the onboarding prompt at the top, privacy statement, commands.
