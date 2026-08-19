# DeepSeek Harness Cost Usage Tracker

Persistent, cross-session token accounting and estimated-cost reporting for DeepSeek Harness. The plugin records provider-reported token usage in an idempotent SQLite ledger, backfills historical sessions, and adds a **Usage & Cost** page to Web Settings.

> Token counts are stored independently of pricing. Every dollar amount in the dashboard and CSV is explicitly an **estimate** calculated from the pricing rules currently configured. Usage with no matching rate is unpriced, never treated as `$0`.

## Features

- Captures live `assistant/chunk` and final `assistant/message` usage.
- Imports persisted session history with resumable checkpoints.
- Prevents chunk/final double counting by reporting only the latest sample for each session turn and step.
- Attributes usage to the active provider and model.
- Tracks input, output, cache-read, and cache-write tokens separately.
- Applies exact and wildcard pricing rules without rewriting historical usage.
- Reports totals, UTC daily trends, provider/model breakdowns, and paginated sessions.
- Exports the current dashboard filter as CSV.
- Refreshes an open dashboard every five seconds.
- Stores data under the DSH home directory by default.

## Requirements

| Component | Version |
|---|---|
| DeepSeek Harness | `0.1.0-rc.7` |
| Node.js | 24 or newer |
| pnpm | 10.33 or compatible |

## Build and test

```powershell
pnpm install --ignore-scripts
pnpm check
```

`pnpm check` type-checks both faces, runs the test suite, generates strict Typert Remote artifacts, and builds the Host and lazy browser bundles.

To create installable archives:

```powershell
New-Item -ItemType Directory -Force dist | Out-Null
pnpm --filter @dsh-plugins/cost-usage pack --pack-destination ./dist
pnpm --filter @dsh-plugins/client-ui-cost-usage pack --pack-destination ./dist
```

## Install into a Web profile

1. Build and pack both packages as shown above.
2. Add both archives to the profile. Use absolute archive paths when running outside this repository:

   ```powershell
   dsh plugin --profile web add .\dist\dsh-plugins-cost-usage-0.1.0.tgz .\dist\dsh-plugins-client-ui-cost-usage-0.1.0.tgz
   ```

3. Merge [`examples/cost-usage.cordis.patch.yml`](./examples/cost-usage.cordis.patch.yml) into the Web profile's `cordis.patch.yml`. The profile is normally under `${DSH_HOME}/profiles/web/`; when `DSH_HOME` is unset, DSH uses the user home `.dsh` directory.
4. Restart the existing `dsh web` process and refresh its page. Starting a second server does not update an already running GUI.
5. Open **Settings → Usage & Cost**. The first automatic backfill starts after the Host service initializes.

Both rows belong in the **Host composition**. Do not add them to an agent preset: the ledger and `costUsage` service are shared across sessions, while the UI package advertises a browser contribution from the Host composition.

Inspect the effective composition before booting if needed:

```powershell
dsh --profile web --dump-config
```

## Configuration

Configure the `cost-usage` Cordis row:

| Key | Type | Default | Description |
|---|---|---|---|
| `databasePath` | string | `${DSH_HOME}/cost-usage/ledger.sqlite` | SQLite ledger path. Parent directories and the database file are created owner-only. |
| `backfillConcurrency` | integer, 1–16 | `4` | Maximum persisted sessions read concurrently. |
| `autoBackfill` | boolean | `true` | Start a historical scan when the service initializes. |

Example with an explicit database path:

```yaml
- id: cost-usage
  name: '@dsh-plugins/cost-usage'
  config:
    databasePath: 'D:\dsh-data\cost-usage.sqlite'
    autoBackfill: true
    backfillConcurrency: 4
```

## Pricing rules

The initial pricing table is empty. Add rules in **Settings → Usage & Cost → Data & pricing**. Rates are USD per one million tokens and may be set independently for input, output, cache read, and cache write buckets.

Rule precedence is deterministic:

1. exact provider + exact model
2. exact provider + `*`
3. `*` + exact model
4. `*` + `*`

At least one bucket rate is required. A missing bucket rate leaves that bucket unpriced. Changing a rule immediately recalculates historical estimates because raw token usage—not historical dollar values—is stored.

## Data model and collection behavior

The SQLite ledger contains four tables:

- `usage_events` — immutable provider usage samples keyed by session and event sequence.
- `session_metadata` — session title, creation time, workspace, parent, and delegation depth.
- `pricing_rules` — current exact/wildcard rates.
- `collector_state` — contiguous backfill checkpoints and worker status.

Live collection never advances a historical checkpoint. During backfill, the service folds the full ordered log, inserts only events beyond the checkpoint, and advances the checkpoint only after the session transaction succeeds. Existing live rows become harmless duplicate inserts. Reports rank all samples by event sequence and select the latest sample per `(session, turn, step)`.

See the approved [design](./docs/plans/2026-03-17-cost-usage-tracker-design.md) and [implementation plan](./docs/plans/2026-03-17-cost-usage-tracker-implementation.md) for detailed rationale.

## Development commands

| Command | Purpose |
|---|---|
| `pnpm typecheck` | Type-check Host and Client projects. |
| `pnpm test` | Run all Vitest suites. |
| `pnpm build` | Generate types/Remote artifacts and build both packages. |
| `pnpm check` | Run type-checking, tests, and a production build. |
| `pnpm --filter @dsh-plugins/cost-usage bundle` | Build Host ESM and Typert artifacts. |
| `pnpm --filter @dsh-plugins/client-ui-cost-usage bundle` | Build the Host loader and browser lazy-CJS bundle. |

## Troubleshooting

### Usage appears but estimated cost is unavailable

No current pricing rule covers those token buckets. Add an exact or wildcard rule. The dashboard will recompute prior sessions without another backfill.

### Historical sessions are missing

Open **Data & pricing** and run **Historical backfill**. The status shows scanned sessions, imported events, and contained errors. Re-running is safe and idempotent.

### The Settings page does not appear

Confirm that both package archives are installed, both composition rows are present, and `dsh --profile web --dump-config` includes them. Restart the existing Web process; a browser refresh alone cannot load a newly installed Client package.

### Typert Remote artifacts are missing from an archive

Run `pnpm build` before packing. The Host bundle generates `typert.host.*` and `typert.remote-client.*`; the package `files` allowlist includes those generated contracts.

### A dollar total seems incomplete

Check **Pricing coverage**. Known cost sums only buckets with configured rates. Uncovered token counts remain visible and are never assigned a zero price.

## License

MIT — see [LICENSE](LICENSE).
