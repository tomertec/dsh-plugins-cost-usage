# DSH Cost Usage Tracker Design

## Objective

Build a persistent, installable Cordis plugin for DeepSeek Harness that backfills historical model usage, tracks new usage continuously, and presents token and estimated-cost reports in the DSH Web GUI.

The plugin tracks all available token usage. Monetary cost is optional and is calculated only when a matching pricing rule exists. Unknown pricing is never represented as zero cost.

## Architecture

The plugin has two halves:

- **Host plugin:** subscribes to session events, performs historical backfill through `sessionQuery`, persists normalized usage records, applies optional pricing rules, and serves aggregate reports.
- **Client plugin:** contributes a Usage & Cost dashboard to the DSH Web GUI and communicates with the Host through JSON-safe RPC calls.

The package will be maintained as an independent DSH plugin in this repository. It will include an example Cordis composition for persistent mounting.

### Persistence

An embedded SQLite database stores the ledger. Each imported usage event is uniquely identified by session ID and event sequence, making collection idempotent across backfills, restarts, retries, and duplicate event delivery.

## Components

### Backfill Worker

The backfill worker:

1. Lists existing sessions through `sessionQuery`.
2. Reads each complete session event log.
3. Folds request-context events to identify the provider and model active for each model response.
4. Imports provider usage samples from `assistant/chunk` usage records and finalized `assistant/message` events. When both report the same turn/step, the later finalized sample replaces the earlier sample for accounting instead of being counted twice.
5. Saves resumable progress and processes sessions in bounded batches.

### Live Collector

The live collector listens to `session/event`, tracks the latest request context for each live session, and inserts provider usage samples. Database uniqueness constraints make repeated delivery harmless, while reports select the latest sample for each session/turn/step so provisional chunk usage and finalized message usage are not double-counted.

### SQLite Ledger

The initial schema contains:

- `usage_events`: session ID, event sequence, turn, step, sample kind, timestamp, provider, model, input tokens, output tokens, cache-read tokens, cache-write tokens, and attribution state.
- `pricing_rules`: provider/model match criteria and per-million-token rates for each token bucket.
- `collector_state`: schema version, backfill status, and resumable progress.

Indexes support reporting by date, provider/model, and session.

Token buckets are stored independently from monetary estimates. Reports apply current pricing rules at query time, so changing a rule recalculates historical estimates without rewriting usage rows.

### Reporting Service

The Host reporting service provides JSON-safe operations for:

- Today, current-month, and custom-range totals.
- Daily trend data.
- Provider and model breakdowns.
- Paginated session summaries and session details.
- Pricing-rule management.
- Manual backfill control and status.
- CSV export using the same validated filters as dashboard reports.

Reports return known estimated cost and pricing coverage separately. Unpriced usage remains visible.

### Web Dashboard

The dashboard contains:

- Summary cards for token totals, known estimated cost, and pricing coverage.
- A daily usage trend chart.
- Provider/model breakdown tables.
- A paginated session table.
- Date, provider, model, and session filters.
- Unknown-price indicators.
- A pricing-rule editor.
- Manual backfill status and control.
- CSV export.

The UI uses DSH Client Slots rather than replacing product-owned layout regions.

## Data Flow

### Historical Import

`sessionQuery.listSessions()` → read each session log → fold request context → normalize usage-bearing assistant chunk/message samples → transactionally insert unseen ledger rows → persist backfill progress.

### Live Collection

`session/event` → update in-memory request context or normalize assistant usage → insert with `(session_id, event_seq)` uniqueness → make updated aggregates available to dashboard queries.

### Reporting

Dashboard filter request → validate range and pagination → aggregate stored token buckets → match current pricing rules → return detached JSON summary → render dashboard.

## Pricing Semantics

Pricing rules can match provider and model and define separate per-million-token rates for:

- Uncached input.
- Output.
- Cache read.
- Cache write.

More-specific rules take precedence over broader rules. Usage without a complete matching rate remains unpriced for affected buckets. The UI labels all monetary figures as estimates and reports the priced-token coverage percentage.

## Reliability and Error Handling

- Database writes use transactions and unique constraints.
- Backfill is resumable and bounded.
- Malformed usage events are skipped and logged with session/sequence context without stopping collection.
- Missing route context is stored as unknown and can be reclassified by a later rebuild.
- Pricing changes affect reports immediately because token data is canonical.
- Migration failure prevents plugin activation instead of permitting partial writes.
- Dashboard RPC failures show retryable error states without affecting Host collection.
- Shutdown disposes event listeners and completes or rolls back active writes.

## Testing Strategy

### Host Tests

- Correct accounting for all token buckets.
- Provider/model attribution across request-context changes.
- Idempotent historical imports, restarts, and duplicate events.
- Pricing precedence, unknown pricing, and historical recalculation.
- SQLite migrations and transaction rollback.
- Resumable backfill behavior.
- Date, model, provider, and session aggregation.
- Filter validation, pagination, and CSV output.
- Cordis lifecycle cleanup.

### Client Tests

- Summary, trend, and table rendering.
- Date and breakdown filters.
- Pagination and loading states.
- Unknown-price and partial-coverage presentation.
- Pricing editor validation.
- Backfill controls and retryable RPC errors.
- CSV export behavior.

### Integration Tests

- Backfill existing fixture sessions and compare ledger totals with their source events.
- Append a new usage-bearing assistant event and verify live reporting.
- Restart the plugin and verify persistence without duplicate rows.
- Change a pricing rule and verify historical estimated costs recalculate.

## Acceptance Criteria

1. Existing sessions are backfilled without duplicate usage rows.
2. New model responses appear automatically in reports.
3. Token totals match source session events.
4. Reports filter by date, provider, model, and session.
5. Unknown pricing remains visible and is never represented as zero cost.
6. DSH restarts preserve collected usage.
7. Pricing-rule changes recalculate historical estimates.
8. Dashboard failures do not interrupt Host collection.
