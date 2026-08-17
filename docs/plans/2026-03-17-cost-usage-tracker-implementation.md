# DSH Cost Usage Tracker Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build a persistent DeepSeek Harness Cordis plugin that backfills and tracks model token usage, applies optional pricing rules, and exposes a Usage & Cost dashboard in the Web GUI.

**Architecture:** A Host package owns an idempotent SQLite ledger, a replay-aware collector over `sessionQuery` and `session/event`, reporting logic, and a generated Typert Remote. A separate Client package registers an additive `settings.section` page, reads the Remote through a controller, and renders summary, trend, model, session, pricing, backfill, and CSV controls. The plugin stores token buckets as canonical facts and applies current pricing rules at report time.

**Tech Stack:** TypeScript 6, Cordis 4, DeepSeek Harness 0.1.0-rc.7 APIs, Node 24 `node:sqlite`, Typert Remote generation, React 18, CSS Modules, tsdown, Vitest, Testing Library, pnpm workspaces.

---

## Source-of-truth references

- Approved design: `docs/plans/2026-03-17-cost-usage-tracker-design.md`
- Host event: `session/event(session, event)`; provider usage can appear first on `assistant/chunk.data.chunk` when `chunk.type === 'usage'` and again on finalized `assistant/message.data.usage`. Accounting keeps only the latest sample for each session/turn/step.
- Route attribution: fold the latest `request/context.data.{provider,model}`, with `request/header.data.header.config` as fallback.
- Historical reads: `ctx.sessionQuery.listSessions()` and `ctx.sessionQuery.readSession(sessionId)`.
- UI seat: additive root-scoped `settings.section`, registered with `{ id, order, label }` through `ctx.slots.inject()`.
- Database default: `dshHomePath('cost-usage', 'ledger.sqlite')`.
- The Host service belongs in the host composition because it aggregates data across sessions. Do not place it in an agent preset.
- Before changing an actual deployment composition, load and follow `@editing-cordis-compositions`; never edit a shipped preset.

## Repository layout

```text
.
├── build/
│   └── tsdown.client.ts
├── docs/plans/
├── examples/
│   └── web-cost-usage.patch.yml
├── packages/
│   ├── cost-usage/
│   │   ├── src/
│   │   │   ├── collector.ts
│   │   │   ├── database.ts
│   │   │   ├── index.ts
│   │   │   ├── pricing.ts
│   │   │   ├── reporting.ts
│   │   │   └── types.ts
│   │   └── tests/
│   └── client-ui-cost-usage/
│       ├── src/client/
│       │   ├── CostUsageSection.module.css
│       │   ├── CostUsageSection.tsx
│       │   ├── controller.ts
│       │   ├── index.ts
│       │   └── locales.ts
│       └── tests/
├── package.json
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── tsconfig.host.json
├── tsconfig.client.json
└── vitest.config.ts
```

### Task 1: Scaffold the workspace and both plugin packages

**Files:**
- Create: `.gitignore`
- Create: `package.json`
- Create: `pnpm-workspace.yaml`
- Create: `tsconfig.base.json`
- Create: `tsconfig.host.json`
- Create: `tsconfig.client.json`
- Create: `vitest.config.ts`
- Create: `build/tsdown.client.ts`
- Create: `packages/cost-usage/package.json`
- Create: `packages/cost-usage/tsconfig.json`
- Create: `packages/cost-usage/tsdown.config.ts`
- Create: `packages/client-ui-cost-usage/package.json`
- Create: `packages/client-ui-cost-usage/tsconfig.json`
- Create: `packages/client-ui-cost-usage/tsdown.config.ts`
- Create: `packages/client-ui-cost-usage/src/index.ts`
- Create: `packages/client-ui-cost-usage/src/css-modules.d.ts`

**Step 1: Create the root workspace manifests**

Use private pnpm workspaces over `packages/*`. Pin DSH packages to `^0.1.0-rc.7`, Cordis to `^4.0.1`, React to `^18.2.0`, and Node to `>=24.0.0`. Root scripts:

```json
{
  "scripts": {
    "build:types": "tsc -b tsconfig.host.json tsconfig.client.json",
    "bundle": "pnpm -r --if-present run bundle",
    "build": "pnpm build:types && pnpm bundle",
    "test": "vitest run",
    "typecheck": "tsc -b tsconfig.host.json tsconfig.client.json --pretty false",
    "check": "pnpm typecheck && pnpm test && pnpm build"
  }
}
```

The root TypeScript config must use `target: ES2024`, `module: ESNext`, `moduleResolution: Bundler`, strict mode, declarations, `allowImportingTsExtensions`, `rewriteRelativeImportExtensions`, `exactOptionalPropertyTypes`, and `noUncheckedIndexedAccess`.

**Step 2: Configure the Host package**

Name it `@dsh-plugins/cost-usage`. Export `.`, `./types`, `./typert`, `./remote`, `./src/*`, and `./package.json`. Add peer dependencies for Cordis, DSH session/session-title/session-query/home-paths/typert-protocol, and schemastery. Add `@deepseek-ai/dsh-typert-generator` and tsdown as development dependencies.

Its tsdown config must bundle emitted `lib/types/{index,types}.js` as ESM and include:

```ts
plugins: [typertPlugin({ mode: 'package', faces: ['host'] })]
```

The repository root must contain `tsconfig.host.json`; the Typert plugin uses it to locate the workspace.

**Step 3: Configure the Client package**

Name it `@dsh-plugins/client-ui-cost-usage`. Its Node half is intentionally empty:

```ts
/** Host loader entry for a browser-only surface plugin. */
export function apply(): void {}
```

Add this client manifest:

```json
{
  "dsh": {
    "client": {
      "platform": "web",
      "inject": [
        "@deepseek-ai/dsh-client-runtime",
        "@deepseek-ai/dsh-api-remotes",
        "@deepseek-ai/dsh-client-locale",
        "@deepseek-ai/dsh-client-ui-settings"
      ]
    }
  }
}
```

**Step 4: Add the independent client bundler helper**

Adapt the MIT-licensed DSH rc.7 helper from `packages/client/tsdown.client.ts` into `build/tsdown.client.ts`. Preserve the `window.__ModuleLoader__.load({ id, factory })` wrapper, platform externals, CSS Module compilation with Lightning CSS, source maps, and style-tag ownership. Extend the generated-Remote allowlist to accept:

```ts
const GENERATED_REMOTE = /^(?:@deepseek-ai\/dsh-[a-z0-9-]+|@dsh-plugins\/cost-usage)\/remote$/
```

Do not emit a normal browser ESM bundle; DSH requires the lazy-CJS module-table wrapper.

**Step 5: Install and verify the empty workspace**

Run:

```powershell
pnpm install
pnpm typecheck
```

Expected: dependency installation succeeds and TypeScript reports no errors.

**Step 6: Commit**

```powershell
git add .gitignore package.json pnpm-workspace.yaml tsconfig*.json vitest.config.ts build packages
 git commit -m "chore: scaffold cost usage plugin workspace"
```

### Task 2: Define strict shared contracts and pricing semantics

**Files:**
- Create: `packages/cost-usage/src/types.ts`
- Create: `packages/cost-usage/src/pricing.ts`
- Test: `packages/cost-usage/tests/pricing.spec.ts`

**Step 1: Write failing pricing tests**

Cover exact/wildcard precedence, bucket-specific unknown rates, zero-token reports, and mixed priced/unpriced usage:

```ts
it('prefers exact provider and model over wildcard rules', () => {
  const rule = selectPricingRule([
    rule('*', '*', 1),
    rule('deepseek', '*', 2),
    rule('deepseek', 'deepseek-chat', 3),
  ], 'deepseek', 'deepseek-chat')
  expect(rule?.inputUsdPerMillion).toBe(3)
})

it('does not treat an unknown output rate as zero cost', () => {
  const priced = priceUsage(
    { inputTokens: 1_000_000, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 },
    rule('deepseek', 'deepseek-chat', 1, undefined),
  )
  expect(priced.knownCostUsd).toBe(1)
  expect(priced.pricedTokens).toBe(1_000_000)
  expect(priced.unpricedTokens).toBe(10)
})
```

**Step 2: Run the test and verify failure**

Run:

```powershell
pnpm vitest run packages/cost-usage/tests/pricing.spec.ts
```

Expected: FAIL because `pricing.ts` does not exist.

**Step 3: Implement the contracts**

Define readonly JSON-safe types for:

- `UsageBuckets`
- `PricingRule` and `PricingRuleInput`
- `PriceResult`
- `ReportFilter`
- `DashboardReport`
- `DailyUsagePoint`
- `ModelUsageRow`
- `SessionUsageRow`
- `SessionPageRequest` and `SessionPage`
- `BackfillStatus`
- CSV result and pricing CRUD requests

Rules use `providerPattern` and `modelPattern`, where only `*` or an exact string is accepted. Rates are optional nonnegative finite USD-per-million values.

Implement precedence as exact/exact, exact/wildcard, wildcard/exact, wildcard/wildcard. `priceUsage()` must price each nonzero bucket independently and return both priced and unpriced token counts. Empty totals use `coverage: null`; never manufacture a 100% or 0% coverage claim without usage.

**Step 4: Run the test and verify success**

Run the same Vitest command.

Expected: PASS.

**Step 5: Commit**

```powershell
git add packages/cost-usage/src/types.ts packages/cost-usage/src/pricing.ts packages/cost-usage/tests/pricing.spec.ts
 git commit -m "feat: define cost pricing semantics"
```

### Task 3: Build the SQLite ledger and migration boundary

**Files:**
- Create: `packages/cost-usage/src/database.ts`
- Test: `packages/cost-usage/tests/database.spec.ts`

**Step 1: Write failing database tests**

Use `:memory:`. Assert schema creation, duplicate protection, transaction rollback, pricing CRUD, per-session capture progress, and reopen behavior against a temporary file.

Core idempotency assertion:

```ts
expect(db.insertUsage(sampleUsage({ eventSeq: 12 }))).toBe(true)
expect(db.insertUsage(sampleUsage({ eventSeq: 12 }))).toBe(false)
expect(db.countUsage()).toBe(1)
```

**Step 2: Run the test and verify failure**

```powershell
pnpm vitest run packages/cost-usage/tests/database.spec.ts
```

Expected: FAIL because `CostUsageDatabase` is missing.

**Step 3: Implement database opening and schema v1**

Use a dynamic `import('node:sqlite')`, create missing parent directories with owner-only permissions, open `DatabaseSync`, and set a plugin-specific `application_id`. Reject a nonempty database with another application ID. Enable `WAL` for files and `MEMORY` for `:memory:`.

Create strict tables:

```sql
CREATE TABLE usage_events (
  session_id TEXT NOT NULL,
  event_seq INTEGER NOT NULL,
  turn INTEGER NOT NULL,
  step INTEGER NOT NULL,
  sample_kind TEXT NOT NULL CHECK (sample_kind IN ('chunk', 'message')),
  event_time INTEGER NOT NULL,
  provider TEXT,
  model TEXT,
  input_tokens INTEGER NOT NULL CHECK (input_tokens >= 0),
  output_tokens INTEGER NOT NULL CHECK (output_tokens >= 0),
  cache_read_tokens INTEGER NOT NULL CHECK (cache_read_tokens >= 0),
  cache_write_tokens INTEGER NOT NULL CHECK (cache_write_tokens >= 0),
  PRIMARY KEY (session_id, event_seq)
) STRICT;

CREATE TABLE session_metadata (
  session_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  title TEXT,
  cwd TEXT,
  parent_session TEXT,
  delegation_depth INTEGER,
  captured_through_seq INTEGER NOT NULL DEFAULT -1
) STRICT;

CREATE TABLE pricing_rules (
  id INTEGER PRIMARY KEY,
  provider_pattern TEXT NOT NULL,
  model_pattern TEXT NOT NULL,
  input_usd_per_million REAL,
  output_usd_per_million REAL,
  cache_read_usd_per_million REAL,
  cache_write_usd_per_million REAL,
  updated_at INTEGER NOT NULL,
  UNIQUE (provider_pattern, model_pattern)
) STRICT;

CREATE TABLE collector_state (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  last_started_at INTEGER,
  last_finished_at INTEGER,
  sessions_total INTEGER NOT NULL DEFAULT 0,
  sessions_scanned INTEGER NOT NULL DEFAULT 0,
  events_imported INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0
) STRICT;
```

Add indexes on `event_time`, `(provider, model)`, and `(session_id, turn, step, event_seq)`. Stamp `PRAGMA user_version = 1` only after successful schema creation.

**Step 4: Implement repository methods**

Provide narrow methods rather than exposing `DatabaseSync`: `insertUsage`, `upsertSession`, `capturedThrough`, `markCapturedThrough`, `listPricingRules`, `putPricingRule`, `deletePricingRule`, `queryGroupedUsage`, `getBackfillStatus`, `setBackfillStatus`, and `close`.

Every returned object must be detached plain data. Wrap multi-row imports and progress updates in one transaction.

**Step 5: Run tests**

Expected: all database tests PASS.

**Step 6: Commit**

```powershell
git add packages/cost-usage/src/database.ts packages/cost-usage/tests/database.spec.ts
 git commit -m "feat: add idempotent sqlite usage ledger"
```

### Task 4: Normalize session logs into attributable usage records

**Files:**
- Create: `packages/cost-usage/src/collector.ts`
- Test: `packages/cost-usage/tests/collector.spec.ts`

**Step 1: Write failing fold tests**

Build real `SessionEvent` fixtures and test:

- `request/context` followed by a usage-bearing `assistant/message`.
- A usage `assistant/chunk` followed by a finalized `assistant/message` for the same turn/step.
- A usage chunk without a finalized message, representing a billed failed/cancelled request.
- Route changes between two responses.
- `request/header` fallback before any request context.
- Missing route stored as `null`, not an invented provider/model.
- Usage-absent assistant messages skipped.
- Cache buckets default to zero.
- Invalid/non-finite/negative buckets skipped with a structured diagnostic.
- Events at or below `capturedThroughSeq` not emitted while earlier route context is still folded.

**Step 2: Run the test and verify failure**

```powershell
pnpm vitest run packages/cost-usage/tests/collector.spec.ts
```

Expected: FAIL because the collector fold is missing.

**Step 3: Implement a pure fold**

The pure API should be:

```ts
export interface FoldResult {
  readonly usage: readonly UsageEventInput[]
  readonly capturedThroughSeq: number
  readonly latestRoute: { provider: string; model: string } | null
  readonly diagnostics: readonly CollectorDiagnostic[]
}

export function foldSessionEvents(
  sessionId: string,
  events: readonly SessionEvent[],
  capturedThroughSeq: number,
): FoldResult
```

Always process context events from the start so an incremental import can attribute later events correctly. Emit only usage rows with `seq > capturedThroughSeq`.

For live collection, expose `foldLiveEvent(state, event)` using the same normalization helper. Do not duplicate token validation between backfill and live paths.

**Step 4: Run tests**

Expected: PASS.

**Step 5: Commit**

```powershell
git add packages/cost-usage/src/collector.ts packages/cost-usage/tests/collector.spec.ts
 git commit -m "feat: fold session events into usage records"
```

### Task 5: Add resumable backfill and live collection

**Files:**
- Create: `packages/cost-usage/src/index.ts`
- Test: `packages/cost-usage/tests/service.spec.ts`

**Step 1: Write failing service tests**

Create a Cordis `Context` with fake `sessionQuery` and fake session events. Assert:

- Startup backfill imports every persisted session.
- Re-running backfill inserts zero duplicates.
- A stopped backfill resumes from each session's captured sequence.
- One unreadable session increments the error count but does not stop others.
- Live `session/event` usage appears immediately.
- A service mounted after a session already exists seeds route state from `session.events`.
- `session/disposed` clears in-memory route state.
- Stopping the plugin aborts backfill, removes listeners, and closes SQLite.

**Step 2: Run the test and verify failure**

```powershell
pnpm vitest run packages/cost-usage/tests/service.spec.ts
```

Expected: FAIL because `CostUsageService` is missing.

**Step 3: Implement service configuration and lifecycle**

```ts
export interface Config {
  readonly databasePath?: string
  readonly backfillConcurrency?: number
  readonly autoBackfill?: boolean
}
```

Defaults: `dshHomePath('cost-usage', 'ledger.sqlite')`, concurrency `4`, auto-backfill `true`. Validate concurrency as a safe integer from 1 through 16.

`CostUsageService` extends `TypertRemoteService`, calls `super(ctx, 'costUsage')`, and declares `static inject = ['sessionQuery']`. In `Service.init`:

1. Open the database.
2. Register `session/event` and `session/disposed` listeners owned by the fiber.
3. Start backfill without blocking dashboard availability.
4. Register a disposer that aborts the worker, awaits its tail, and closes the database.

**Step 4: Implement bounded backfill**

Use one shared session cursor and at most `backfillConcurrency` workers. For each session:

1. Read the complete validated log with `sessionQuery.readSession()`.
2. Read the latest title with `sessionQuery.readTitle()`.
3. Fold all context but emit only events beyond stored progress.
4. Transactionally upsert metadata, insert unseen usage, and advance `captured_through_seq`.
5. Update detached status counters.

Guard `runBackfill()` so concurrent manual requests share one in-flight promise instead of starting duplicate scans.

**Step 5: Implement live collection**

On first event for a session, seed route state by folding `session.events` through the event immediately preceding the delivered one. Apply the new event once and insert usage idempotently. Do **not** advance `captured_through_seq` from the live path: that field represents a contiguous historical scan, and jumping it ahead could cause backfill to skip older events. The next backfill safely sees live rows as duplicates and then advances the contiguous checkpoint.

Log diagnostics with session ID and sequence only; never stringify a whole Session or event object.

**Step 6: Run tests**

Expected: PASS.

**Step 7: Commit**

```powershell
git add packages/cost-usage/src/index.ts packages/cost-usage/tests/service.spec.ts
 git commit -m "feat: collect historical and live usage"
```

### Task 6: Implement reports, session pagination, and CSV

**Files:**
- Create: `packages/cost-usage/src/reporting.ts`
- Test: `packages/cost-usage/tests/reporting.spec.ts`

**Step 1: Write failing report tests**

Seed multiple days, providers, models, and sessions. Assert:

- Inclusive start and exclusive end timestamps.
- Today/month/custom filters.
- Daily chronological points including zero-usage gaps.
- Provider/model breakdown sorting by descending tokens.
- Session pagination and stable tie-breaking by session ID.
- Current pricing rules recalculate old usage immediately.
- Known cost and pricing coverage stay separate.
- Unknown route and unknown price rows remain visible.
- CSV quotes commas, quotes, and newlines and uses the same filters.

**Step 2: Run the test and verify failure**

```powershell
pnpm vitest run packages/cost-usage/tests/reporting.spec.ts
```

Expected: FAIL because reporting functions are missing.

**Step 3: Implement validated filters**

Reject invalid ranges, page sizes outside 1–100, negative pages, and empty provider/model/session filter strings. Keep all timestamps as epoch milliseconds on the wire.

**Step 4: Implement grouped reporting**

First select the latest usage sample for each `(session_id, turn, step)` with a window function ordered by `event_seq DESC`; this replaces provisional chunk usage with finalized message usage without double-counting while retaining chunk-only failed requests. Group those canonical samples by day/provider/model/session, then apply `selectPricingRule()` and `priceUsage()` in TypeScript. Fold priced groups into dashboard and session totals. Return `knownCostUsd`, `pricedTokens`, `unpricedTokens`, and `coverage` rather than a misleading single cost.

**Step 5: Implement CSV**

Export session/model grouped rows with columns:

```text
date,session_id,title,provider,model,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,known_cost_usd,pricing_coverage
```

Use CRLF and RFC 4180 quoting. Name files `dsh-cost-usage-YYYY-MM-DD.csv`.

**Step 6: Run tests and commit**

```powershell
pnpm vitest run packages/cost-usage/tests/reporting.spec.ts
git add packages/cost-usage/src/reporting.ts packages/cost-usage/tests/reporting.spec.ts
git commit -m "feat: report usage and estimated cost"
```

### Task 7: Expose the Host Remote and generate strict artifacts

**Files:**
- Modify: `packages/cost-usage/src/index.ts`
- Modify: `packages/cost-usage/src/types.ts`
- Generated: `packages/cost-usage/lib/typert.host.{js,d.ts}`
- Generated: `packages/cost-usage/lib/typert.remote-client.{js,d.ts,d.ts.map}`
- Test: `packages/cost-usage/tests/remote.spec.ts`

**Step 1: Write failing Remote tests**

Exercise the service methods directly and verify JSON-safe detached results, rule validation, duplicate rule replacement, deletion, shared manual backfill, and CSV output.

**Step 2: Add decorated methods**

Expose only these narrow methods:

```ts
@Remote('dashboard') dashboard(request: DashboardRequest): Promise<DashboardReport>
@Remote('sessions') sessions(request: SessionPageRequest): Promise<SessionPage>
@Remote('pricing') pricing(): Promise<readonly PricingRule[]>
@Remote('putPricing') putPricing(request: PricingRuleInput): Promise<PricingRule>
@Remote('deletePricing') deletePricing(request: { readonly id: number }): Promise<{ readonly deleted: boolean }>
@Remote('backfill') backfill(): Promise<BackfillStatus>
@Remote('backfillStatus') backfillStatus(): Promise<BackfillStatus>
@Remote('exportCsv') exportCsv(request: DashboardRequest): Promise<CsvExport>
```

Typert schemas must reject unknown properties. Infrastructure failures reject; expected validation failures use explicit typed business-error unions.

**Step 3: Build types and generate artifacts**

```powershell
pnpm build:types
pnpm --filter @dsh-plugins/cost-usage bundle
```

Expected: the Host bundle and all `typert.*` files exist. Inspect the generated Remote map and confirm namespace `costUsage` with all eight methods.

**Step 4: Run Remote tests and commit**

```powershell
pnpm vitest run packages/cost-usage/tests/remote.spec.ts
git add packages/cost-usage
 git commit -m "feat: expose cost usage remote API"
```

### Task 8: Build the Client controller and reactive state

**Files:**
- Create: `packages/client-ui-cost-usage/src/client/controller.ts`
- Create: `packages/client-ui-cost-usage/src/client/locales.ts`
- Test: `packages/client-ui-cost-usage/tests/controller.spec.ts`

**Step 1: Write failing controller tests**

Use a fake `ctx.remote.costUsage`. Assert cold → loading → ready, stale-response suppression, retryable errors, filter resets to page 0, pricing mutations followed by reload, manual backfill status, and CSV delivery.

**Step 2: Run the test and verify failure**

```powershell
pnpm vitest run packages/client-ui-cost-usage/tests/controller.spec.ts
```

Expected: FAIL because the controller is missing.

**Step 3: Implement one observable controller**

The immutable snapshot contains:

```ts
type CostUsageState =
  | { status: 'idle'; filters: DashboardRequest }
  | { status: 'loading'; filters: DashboardRequest; previous?: ReadyData }
  | { status: 'ready'; filters: DashboardRequest; data: ReadyData }
  | { status: 'error'; filters: DashboardRequest; message: string; previous?: ReadyData }
```

Implement stable `getSnapshot()` and `subscribe()` identities. Methods: `ensure`, `load`, `setFilters`, `setPage`, `putPricing`, `deletePricing`, `runBackfill`, `refreshBackfillStatus`, and `exportCsv`. Increment a request generation before each load and ignore late responses.

Unwrap `RemoteResult<T>` explicitly. Never hand a Remote service object to a component.

**Step 4: Add English and Chinese locale dictionaries**

Include navigation, loading/error/empty states, card labels, token buckets, estimated-cost disclaimer, pricing coverage, filters, pricing editor, backfill, and export labels.

**Step 5: Run tests and commit**

```powershell
pnpm vitest run packages/client-ui-cost-usage/tests/controller.spec.ts
git add packages/client-ui-cost-usage/src/client/controller.ts packages/client-ui-cost-usage/src/client/locales.ts packages/client-ui-cost-usage/tests/controller.spec.ts
git commit -m "feat: add cost dashboard controller"
```

### Task 9: Render the summary dashboard and breakdowns

**Files:**
- Create: `packages/client-ui-cost-usage/src/client/CostUsageSection.tsx`
- Create: `packages/client-ui-cost-usage/src/client/CostUsageSection.module.css`
- Create: `packages/client-ui-cost-usage/src/client/index.ts`
- Test: `packages/client-ui-cost-usage/tests/CostUsageSection.client.spec.tsx`

**Step 1: Write failing component tests**

Use Testing Library with a jsdom pragma. Assert visible behavior, not classes:

- Calls `ensure()` on first mount.
- Displays total tokens, known estimated cost, and coverage.
- Shows “Unpriced” rather than `$0` for unknown costs.
- Renders daily bars with accessible labels.
- Renders model and session tables.
- Changes date/provider/model filters.
- Supports previous/next session pages.
- Shows retry after a Remote error.

**Step 2: Run the component test and verify failure**

```powershell
pnpm vitest run packages/client-ui-cost-usage/tests/CostUsageSection.client.spec.tsx
```

Expected: FAIL because the component is missing.

**Step 3: Implement pure presentation**

Receive only injected plain callbacks/controller and a framework-bound snapshot selector. Use semantic `--dsw-*` variables in CSS Modules and no literal colors. Build the trend chart with semantic HTML/CSS bars; do not add a chart dependency.

The cost card text must say “Known estimated cost” and place coverage beside it. If coverage is below 100%, show the unpriced token count.

**Step 4: Register the settings section**

Client entry requirements:

```ts
import type {} from '@dsh-plugins/cost-usage/remote'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'

export const inject = ['slots', 'locale', 'remote', 'remote.costUsage', 'timer']
```

Create one controller in `apply()`, bind it with `bindSnapshotSelector`, register dictionaries, and add:

```ts
ctx.slots.inject('settings.section', () => ctx.slots.register({
  name: 'settings.section',
  id: 'cost-usage',
  order: 12,
  label: () => t('nav'),
  inject: () => ({ controller, useSnapshot, t }),
}, CostUsageSection))
```

After the page first loads, refresh every five seconds through `ctx.interval`; stop polling automatically with the plugin fiber. Also reload on `connection/reset` only if the controller is no longer cold.

**Step 5: Run tests and commit**

```powershell
pnpm vitest run packages/client-ui-cost-usage/tests/CostUsageSection.client.spec.tsx
git add packages/client-ui-cost-usage/src/client packages/client-ui-cost-usage/tests/CostUsageSection.client.spec.tsx
git commit -m "feat: add usage and cost dashboard"
```

### Task 10: Add pricing, backfill, and CSV dashboard controls

**Files:**
- Modify: `packages/client-ui-cost-usage/src/client/CostUsageSection.tsx`
- Modify: `packages/client-ui-cost-usage/src/client/CostUsageSection.module.css`
- Modify: `packages/client-ui-cost-usage/tests/CostUsageSection.client.spec.tsx`

**Step 1: Extend failing component tests**

Assert:

- Empty pricing fields remain unknown rather than becoming zero.
- Negative and non-finite rates are blocked client-side.
- Saving and deleting rules call controller methods.
- Exact and wildcard patterns are explained.
- Backfill status and errors are visible.
- Manual backfill shares the running operation and disables duplicate clicks.
- CSV export creates and revokes an object URL and triggers the expected filename.

**Step 2: Run tests and verify the new cases fail**

Expected: existing tests pass and new tests fail.

**Step 3: Implement controls**

Use local component state for drafts. Send only normalized plain values to the controller. Keep destructive rule deletion behind a confirmation state. Do not store UI drafts in Host settings or SQLite.

Use `Blob`, `URL.createObjectURL`, a temporary anchor, and `URL.revokeObjectURL` for CSV. The Remote returns only `{ filename, content }`.

**Step 4: Run tests and commit**

```powershell
pnpm vitest run packages/client-ui-cost-usage/tests/CostUsageSection.client.spec.tsx
git add packages/client-ui-cost-usage/src/client packages/client-ui-cost-usage/tests/CostUsageSection.client.spec.tsx
git commit -m "feat: manage pricing and exports in dashboard"
```

### Task 11: Add composition patch and installation documentation

**Files:**
- Create: `examples/web-cost-usage.patch.yml`
- Create: `README.md`
- Create: `packages/cost-usage/README.md`
- Create: `packages/client-ui-cost-usage/README.md`
- Test: `packages/cost-usage/tests/package.spec.ts`

**Step 1: Write a failing package contract test**

Read both manifests and the example patch. Assert package names, required exports, the `dsh.client` manifest, and exactly one host row plus one UI row.

**Step 2: Add the host-plane patch**

```yaml
# Apply after the Web profile. Both rows are host-composition rows.
- insert:
    - id: cost-usage
      name: '@dsh-plugins/cost-usage'
      config:
        backfillConcurrency: 4
        autoBackfill: true

    - id: client-ui-cost-usage
      name: '@dsh-plugins/client-ui-cost-usage'
```

Do not put either row in an agent preset. The service is process-wide and the client row belongs to the Web host roster.

**Step 3: Document build and local installation**

Document:

```powershell
pnpm install
pnpm check
pnpm --filter @dsh-plugins/cost-usage pack
pnpm --filter @dsh-plugins/client-ui-cost-usage pack
dsh plugin --profile web add <host-tarball> <client-tarball>
dsh web --patch C:\absolute\path\to\examples\web-cost-usage.patch.yml
```

Explain that a persistent deployment should copy the two inserted rows into its user-owned Web profile patch, not a shipped composition. Explain the SQLite location, optional `databasePath`, empty initial pricing table, wildcard semantics, estimated-cost disclaimer, backfill behavior, and uninstall procedure.

**Step 4: Run tests and commit**

```powershell
pnpm vitest run packages/cost-usage/tests/package.spec.ts
git add README.md examples packages/*/README.md packages/cost-usage/tests/package.spec.ts
git commit -m "docs: add cost usage plugin installation"
```

### Task 12: Run full verification and perform a Web smoke test

**Files:**
- Create: `packages/cost-usage/tests/integration.spec.ts`
- Modify as failures require: implementation files only

**Step 1: Write the integration acceptance test**

Start a real Cordis context with temporary SQLite, fake `sessionQuery`, and two persisted fixture sessions. Verify:

1. Startup backfills both sessions.
2. Duplicate manual backfill changes no totals.
3. A live usage event updates the report.
4. A pricing rule recalculates all historical estimates.
5. Closing and reopening the database preserves totals.
6. Stopping the plugin removes listeners.

**Step 2: Run all automated checks**

```powershell
pnpm check
```

Expected: typecheck, Host tests, Client tests, Host bundles, client lazy-CJS bundle, and generated Typert artifacts all succeed.

**Step 3: Inspect packaged contents**

```powershell
pnpm --filter @dsh-plugins/cost-usage pack --pack-destination .artifacts
pnpm --filter @dsh-plugins/client-ui-cost-usage pack --pack-destination .artifacts
```

Expected: Host tarball includes `lib/index.js`, `lib/types`, and generated Typert/Remote files. Client tarball includes `lib/index.js`, `lib/client.js`, declarations, and manifest.

**Step 4: Smoke-test against the existing DSH Web GUI**

Install both tarballs into the user-owned Web profile and apply `examples/web-cost-usage.patch.yml`. Restart the existing DSH Web process; do not start a replacement server. Refresh `http://127.0.0.1:3080`, open Settings → Usage & Cost, and verify:

- Backfill status completes.
- Existing sessions appear.
- Unknown pricing is visibly unpriced.
- Adding one rule updates historical cost immediately.
- New session usage appears within five seconds.
- CSV download works.
- Browser console and Host logs contain no plugin errors.

Because this changes package/client artifacts rather than a dynamic Client Package, approval policy is irrelevant; a normal Web restart/refresh is required.

**Step 5: Final commit**

```powershell
git add packages docs README.md examples
 git commit -m "test: verify cost usage tracker end to end"
```

**Step 6: Final clean-tree check**

```powershell
git status --short
git log --oneline --decorate -12
```

Expected: clean working tree and one focused commit per task.
