import { open as openFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { normalizePricingRule } from './pricing.ts'
import type {
  BackfillStatus,
  GroupedUsage,
  PricingRule,
  PricingRuleInput,
  ReportFilter,
  SessionMetadataInput,
  UsageEventInput,
} from './types.ts'

const APPLICATION_ID = 1_145_457_493
const SCHEMA_VERSION = 1

interface CountRow { count: number }
interface CaptureRow { captured_through_seq: number }
interface PragmaRow { application_id?: number; user_version?: number }
interface PricingRow {
  id: number
  provider_pattern: string
  model_pattern: string
  input_usd_per_million: number | null
  output_usd_per_million: number | null
  cache_read_usd_per_million: number | null
  cache_write_usd_per_million: number | null
  updated_at: number
}
interface GroupedUsageRow {
  date: string
  session_id: string
  title: string | null
  session_created_at: number
  last_used_at: number
  provider: string | null
  model: string | null
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
}
interface BackfillRow {
  last_started_at: number | null
  last_finished_at: number | null
  sessions_total: number
  sessions_scanned: number
  events_imported: number
  errors: number
}

/** Persistent SQLite owner. No live SQLite object crosses this boundary. */
export class CostUsageDatabase {
  readonly path: string
  private readonly db: DatabaseSync
  private readonly insertUsageStatement: StatementSync
  private readonly upsertSessionStatement: StatementSync
  private readonly captureStatement: StatementSync

  static async open(path: string): Promise<CostUsageDatabase> {
    const actual = path === ':memory:' ? path : resolve(path)
    if (actual !== ':memory:') {
      await mkdir(dirname(actual), { recursive: true, mode: 0o700 })
      try {
        await (await openFile(actual, 'wx', 0o600)).close()
      } catch (error) {
        if (!isAlreadyExists(error)) throw error
      }
    }
    const { DatabaseSync } = await import('node:sqlite')
    const handle = new DatabaseSync(actual)
    try {
      initializeSchema(handle, actual)
      return new CostUsageDatabase(handle, actual)
    } catch (error) {
      handle.close()
      throw error
    }
  }

  private constructor(db: DatabaseSync, path: string) {
    this.db = db
    this.path = path
    this.insertUsageStatement = db.prepare(`
      INSERT OR IGNORE INTO usage_events (
        session_id, event_seq, turn, step, sample_kind, event_time, provider, model,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    this.upsertSessionStatement = db.prepare(`
      INSERT INTO session_metadata (
        session_id, created_at, title, cwd, parent_session, delegation_depth
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        created_at = excluded.created_at,
        title = COALESCE(excluded.title, session_metadata.title),
        cwd = excluded.cwd,
        parent_session = excluded.parent_session,
        delegation_depth = excluded.delegation_depth
    `)
    this.captureStatement = db.prepare(`
      UPDATE session_metadata
      SET captured_through_seq = MAX(captured_through_seq, ?)
      WHERE session_id = ?
    `)
  }

  insertUsage(input: UsageEventInput): boolean {
    validateUsage(input)
    return this.runInsertUsage(input) > 0
  }

  upsertSession(input: SessionMetadataInput): void {
    validateSession(input)
    this.upsertSessionStatement.run(
      input.sessionId,
      input.createdAt,
      input.title,
      input.cwd,
      input.parentSession,
      input.delegationDepth,
    )
  }

  /** Import one contiguous session scan and checkpoint it atomically. */
  importSession(
    session: SessionMetadataInput,
    usage: readonly UsageEventInput[],
    capturedThroughSeq: number,
  ): number {
    validateSession(session)
    if (!Number.isSafeInteger(capturedThroughSeq) || capturedThroughSeq < -1) {
      throw new TypeError('capturedThroughSeq must be an integer at least -1')
    }
    for (const item of usage) {
      validateUsage(item)
      if (item.sessionId !== session.sessionId) throw new TypeError('usage session does not match metadata')
      if (item.eventSeq > capturedThroughSeq) throw new TypeError('usage exceeds the contiguous capture checkpoint')
    }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.upsertSession(session)
      let inserted = 0
      for (const item of usage) inserted += this.runInsertUsage(item)
      this.captureStatement.run(capturedThroughSeq, session.sessionId)
      this.db.exec('COMMIT')
      return inserted
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  capturedThrough(sessionId: string): number {
    const row = this.db.prepare(
      'SELECT captured_through_seq FROM session_metadata WHERE session_id = ?',
    ).get(sessionId) as CaptureRow | undefined
    return row?.captured_through_seq ?? -1
  }

  markCapturedThrough(sessionId: string, seq: number): void {
    if (!Number.isSafeInteger(seq) || seq < -1) throw new TypeError('capture sequence must be at least -1')
    this.captureStatement.run(seq, sessionId)
  }

  countUsage(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM usage_events').get() as unknown as CountRow
    return row.count
  }

  /** Return canonical latest-per-step usage grouped for report folding. */
  queryGroupedUsage(filter: ReportFilter): readonly GroupedUsage[] {
    const clauses = ['ranked.rn = 1', 'ranked.event_time >= ?', 'ranked.event_time < ?']
    const parameters: Array<string | number> = [filter.startTime, filter.endTime]
    if (filter.provider !== undefined) {
      clauses.push('ranked.provider = ?')
      parameters.push(filter.provider)
    }
    if (filter.model !== undefined) {
      clauses.push('ranked.model = ?')
      parameters.push(filter.model)
    }
    if (filter.sessionId !== undefined) {
      clauses.push('ranked.session_id = ?')
      parameters.push(filter.sessionId)
    }
    const rows = this.db.prepare(`
      WITH ranked AS (
        SELECT usage_events.*,
               ROW_NUMBER() OVER (
                 PARTITION BY session_id, turn, step ORDER BY event_seq DESC
               ) AS rn
        FROM usage_events
      )
      SELECT
        strftime('%Y-%m-%d', ranked.event_time / 1000, 'unixepoch') AS date,
        ranked.session_id,
        metadata.title,
        metadata.created_at AS session_created_at,
        MAX(ranked.event_time) AS last_used_at,
        ranked.provider,
        ranked.model,
        SUM(ranked.input_tokens) AS input_tokens,
        SUM(ranked.output_tokens) AS output_tokens,
        SUM(ranked.cache_read_tokens) AS cache_read_tokens,
        SUM(ranked.cache_write_tokens) AS cache_write_tokens
      FROM ranked
      JOIN session_metadata AS metadata ON metadata.session_id = ranked.session_id
      WHERE ${clauses.join(' AND ')}
      GROUP BY date, ranked.session_id, metadata.title, metadata.created_at,
               ranked.provider, ranked.model
      ORDER BY date, ranked.session_id, ranked.provider, ranked.model
    `).all(...parameters) as unknown as GroupedUsageRow[]
    return Object.freeze(rows.map(row => Object.freeze({
      date: row.date,
      sessionId: row.session_id,
      title: row.title,
      sessionCreatedAt: row.session_created_at,
      lastUsedAt: row.last_used_at,
      provider: row.provider,
      model: row.model,
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      cacheReadTokens: row.cache_read_tokens,
      cacheWriteTokens: row.cache_write_tokens,
    })))
  }

  listPricingRules(): readonly PricingRule[] {
    const rows = this.db.prepare(`
      SELECT id, provider_pattern, model_pattern,
             input_usd_per_million, output_usd_per_million,
             cache_read_usd_per_million, cache_write_usd_per_million, updated_at
      FROM pricing_rules
      ORDER BY provider_pattern, model_pattern, id
    `).all() as unknown as PricingRow[]
    return Object.freeze(rows.map(pricingRuleFromRow))
  }

  putPricingRule(input: PricingRuleInput, now = Date.now()): PricingRule {
    const value = normalizePricingRule(input)
    if (!Number.isSafeInteger(now) || now < 0) throw new TypeError('updatedAt must be epoch milliseconds')
    this.db.prepare(`
      INSERT INTO pricing_rules (
        provider_pattern, model_pattern, input_usd_per_million, output_usd_per_million,
        cache_read_usd_per_million, cache_write_usd_per_million, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider_pattern, model_pattern) DO UPDATE SET
        input_usd_per_million = excluded.input_usd_per_million,
        output_usd_per_million = excluded.output_usd_per_million,
        cache_read_usd_per_million = excluded.cache_read_usd_per_million,
        cache_write_usd_per_million = excluded.cache_write_usd_per_million,
        updated_at = excluded.updated_at
    `).run(
      value.providerPattern,
      value.modelPattern,
      value.inputUsdPerMillion ?? null,
      value.outputUsdPerMillion ?? null,
      value.cacheReadUsdPerMillion ?? null,
      value.cacheWriteUsdPerMillion ?? null,
      now,
    )
    const row = this.db.prepare(`
      SELECT id, provider_pattern, model_pattern,
             input_usd_per_million, output_usd_per_million,
             cache_read_usd_per_million, cache_write_usd_per_million, updated_at
      FROM pricing_rules WHERE provider_pattern = ? AND model_pattern = ?
    `).get(value.providerPattern, value.modelPattern) as unknown as PricingRow
    return pricingRuleFromRow(row)
  }

  deletePricingRule(id: number): boolean {
    if (!Number.isSafeInteger(id) || id < 1) throw new TypeError('pricing rule id must be positive')
    return Number(this.db.prepare('DELETE FROM pricing_rules WHERE id = ?').run(id).changes) > 0
  }

  getBackfillStatus(running = false): BackfillStatus {
    const row = this.db.prepare(`
      SELECT last_started_at, last_finished_at, sessions_total, sessions_scanned,
             events_imported, errors FROM collector_state WHERE singleton = 1
    `).get() as unknown as BackfillRow
    return Object.freeze({
      running,
      lastStartedAt: row.last_started_at,
      lastFinishedAt: row.last_finished_at,
      sessionsTotal: row.sessions_total,
      sessionsScanned: row.sessions_scanned,
      eventsImported: row.events_imported,
      errors: row.errors,
    })
  }

  setBackfillStatus(status: Omit<BackfillStatus, 'running'>): void {
    this.db.prepare(`
      UPDATE collector_state SET
        last_started_at = ?, last_finished_at = ?, sessions_total = ?,
        sessions_scanned = ?, events_imported = ?, errors = ?
      WHERE singleton = 1
    `).run(
      status.lastStartedAt,
      status.lastFinishedAt,
      status.sessionsTotal,
      status.sessionsScanned,
      status.eventsImported,
      status.errors,
    )
  }

  close(): void {
    if (this.db.isOpen) this.db.close()
  }

  private runInsertUsage(input: UsageEventInput): number {
    return Number(this.insertUsageStatement.run(
      input.sessionId,
      input.eventSeq,
      input.turn,
      input.step,
      input.sampleKind,
      input.eventTime,
      input.provider,
      input.model,
      input.inputTokens,
      input.outputTokens,
      input.cacheReadTokens,
      input.cacheWriteTokens,
    ).changes)
  }
}

function initializeSchema(db: DatabaseSync, path: string): void {
  const application = db.prepare('PRAGMA application_id').get() as PragmaRow
  const versionRow = db.prepare('PRAGMA user_version').get() as PragmaRow
  const applicationId = application.application_id ?? 0
  const version = versionRow.user_version ?? 0
  const tables = db.prepare(`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*'
  `).all() as unknown as { name: string }[]
  if (applicationId !== 0 && applicationId !== APPLICATION_ID) {
    throw new Error(`cost-usage database at "${path}" belongs to another application`)
  }
  if (applicationId === 0 && tables.length > 0) {
    throw new Error(`cost-usage database at "${path}" is not empty or recognized`)
  }
  if (applicationId === APPLICATION_ID && version !== SCHEMA_VERSION) {
    throw new Error(`cost-usage database schema ${version} is unsupported; expected ${SCHEMA_VERSION}`)
  }
  db.exec(path === ':memory:' ? 'PRAGMA journal_mode = MEMORY' : 'PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  if (version === SCHEMA_VERSION) return
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`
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
      INSERT INTO collector_state (singleton) VALUES (1);
      CREATE INDEX usage_events_time ON usage_events(event_time);
      CREATE INDEX usage_events_route ON usage_events(provider, model);
      CREATE INDEX usage_events_step ON usage_events(session_id, turn, step, event_seq);
    `)
    db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function pricingRuleFromRow(row: PricingRow): PricingRule {
  return Object.freeze({
    id: row.id,
    providerPattern: row.provider_pattern,
    modelPattern: row.model_pattern,
    ...(row.input_usd_per_million === null ? {} : { inputUsdPerMillion: row.input_usd_per_million }),
    ...(row.output_usd_per_million === null ? {} : { outputUsdPerMillion: row.output_usd_per_million }),
    ...(row.cache_read_usd_per_million === null ? {} : { cacheReadUsdPerMillion: row.cache_read_usd_per_million }),
    ...(row.cache_write_usd_per_million === null ? {} : { cacheWriteUsdPerMillion: row.cache_write_usd_per_million }),
    updatedAt: row.updated_at,
  })
}

function validateUsage(input: UsageEventInput): void {
  if (input.sessionId.length === 0) throw new TypeError('sessionId must not be empty')
  for (const [name, value] of Object.entries({
    eventSeq: input.eventSeq,
    turn: input.turn,
    step: input.step,
    eventTime: input.eventTime,
    inputTokens: input.inputTokens,
    outputTokens: input.outputTokens,
    cacheReadTokens: input.cacheReadTokens,
    cacheWriteTokens: input.cacheWriteTokens,
  })) {
    if (!Number.isSafeInteger(value) || value < 0) throw new TypeError(`${name} must be a nonnegative safe integer`)
  }
}

function validateSession(input: SessionMetadataInput): void {
  if (input.sessionId.length === 0) throw new TypeError('sessionId must not be empty')
  if (!Number.isSafeInteger(input.createdAt) || input.createdAt < 0) {
    throw new TypeError('createdAt must be nonnegative epoch milliseconds')
  }
  if (input.delegationDepth !== null
      && (!Number.isSafeInteger(input.delegationDepth) || input.delegationDepth < 0)) {
    throw new TypeError('delegationDepth must be null or nonnegative')
  }
}

function isAlreadyExists(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error
    && (error as { code?: unknown }).code === 'EEXIST'
}
