/** Persistent cross-session usage collection service for DeepSeek Harness. */
import { Context, Service } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type { Session, SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-title'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { CostUsageDatabase } from './database.ts'
import { foldLiveEvent, foldRouteState, foldSessionEvents } from './collector.ts'
import type { LiveFoldState } from './collector.ts'
import { buildCsvExport, buildDashboardReport, buildSessionPage } from './reporting.ts'
import type {
  BackfillStatus,
  CsvExport,
  DashboardReport,
  DashboardRequest,
  PricingRule,
  PricingRuleInput,
  SessionMetadataInput,
  SessionPage,
  SessionPageRequest,
} from './types.ts'

export type * from './types.ts'
export { normalizePricingRule, priceUsage, selectPricingRule } from './pricing.ts'
export { foldLiveEvent, foldRouteState, foldSessionEvents } from './collector.ts'
export { CostUsageDatabase } from './database.ts'
export { buildCsvExport, buildDashboardReport, buildSessionPage, validateReportFilter } from './reporting.ts'

export interface Config {
  readonly databasePath?: string
  readonly backfillConcurrency?: number
  readonly autoBackfill?: boolean
}

interface ResolvedConfig {
  readonly databasePath: string
  readonly backfillConcurrency: number
  readonly autoBackfill: boolean
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    costUsage: CostUsageService
  }
}

/** Host-owned service collecting usage across every Session. */
export class CostUsageService extends TypertRemoteService {
  static inject = ['sessionQuery']
  static Config = s.object({
    databasePath: s.string(),
    backfillConcurrency: s.number().step(1).min(1).max(16),
    autoBackfill: s.boolean(),
  })

  private readonly config: ResolvedConfig
  private database: CostUsageDatabase | undefined
  private readonly routes = new Map<string, LiveFoldState>()
  private shutdown = new AbortController()
  private backfillTail: Promise<BackfillStatus> | undefined
  private initialized = false

  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'costUsage')
    this.config = resolveConfig(config)
  }

  protected async [Service.init](): Promise<void> {
    this.database = await CostUsageDatabase.open(this.config.databasePath)
    this.initialized = true
    this.ctx.on('session/event', (session, event) => this.collectEvent(session, event))
    this.ctx.on('session/disposed', session => { this.routes.delete(session.id) })
    this.ctx.effect(() => async () => {
      this.shutdown.abort()
      try {
        await this.backfillTail
      } finally {
        this.routes.clear()
        this.database?.close()
        this.database = undefined
        this.initialized = false
      }
    }, 'cost-usage.close')
    if (this.config.autoBackfill) void this.runBackfill().catch(() => undefined)
  }

  /** Summary, trend, and model breakdown for one validated range. */
  @Remote('dashboard')
  async dashboard(request: DashboardRequest): Promise<DashboardReport> {
    return buildDashboardReport(this.requireDatabase(), request)
  }

  /** Stable paginated session summaries for one validated range. */
  @Remote('sessions')
  async sessions(request: SessionPageRequest): Promise<SessionPage> {
    return buildSessionPage(this.requireDatabase(), request)
  }

  /** Current pricing rules. */
  @Remote('pricing')
  async pricing(): Promise<readonly PricingRule[]> {
    return this.requireDatabase().listPricingRules()
  }

  /** Create or replace one exact/wildcard pricing rule. */
  @Remote('putPricing')
  async putPricing(request: PricingRuleInput): Promise<PricingRule> {
    return this.requireDatabase().putPricingRule(request)
  }

  /** Delete one pricing rule by id. */
  @Remote('deletePricing')
  async deletePricing(request: { readonly id: number }): Promise<{ readonly deleted: boolean }> {
    return Object.freeze({ deleted: this.requireDatabase().deletePricingRule(request.id) })
  }

  /** Start or join one historical import. */
  @Remote('backfill')
  async backfill(): Promise<BackfillStatus> {
    return this.runBackfill()
  }

  /** Current persisted worker status. */
  @Remote('backfillStatus')
  async backfillStatus(): Promise<BackfillStatus> {
    return this.requireDatabase().getBackfillStatus(this.backfillTail !== undefined)
  }

  /** CSV export using the same report filter and pricing semantics. */
  @Remote('exportCsv')
  async exportCsv(request: DashboardRequest): Promise<CsvExport> {
    return buildCsvExport(this.requireDatabase(), request)
  }

  /** Run or join one bounded historical import. */
  runBackfill(): Promise<BackfillStatus> {
    this.requireDatabase()
    if (this.backfillTail !== undefined) return this.backfillTail
    const tail = this.performBackfill().finally(() => {
      if (this.backfillTail === tail) this.backfillTail = undefined
    })
    this.backfillTail = tail
    return tail
  }

  /** Process one post-commit event. Public for deterministic integration tests. */
  collectEvent(session: Session, event: SessionEvent): void {
    const db = this.requireDatabase()
    const id = session.id as string
    let state = this.routes.get(id)
    if (state === undefined) {
      state = foldRouteState(session.events, event.seq)
    }
    const folded = foldLiveEvent(id, state, event)
    this.routes.set(id, folded.state)
    const title = event.type === 'session/title' ? event.data.title : null
    db.upsertSession(metadataFromHeader(session.header, title))
    if (folded.usage !== null) db.insertUsage(folded.usage)
  }

  /** Explicit close used by tests; Cordis normally owns disposal. */
  async close(): Promise<void> {
    if (!this.initialized) return
    this.shutdown.abort()
    await this.backfillTail
    this.routes.clear()
    this.database?.close()
    this.database = undefined
    this.initialized = false
  }

  private async performBackfill(): Promise<BackfillStatus> {
    const db = this.requireDatabase()
    const query = this.ctx.get('sessionQuery')
    if (query === undefined) throw new Error('cost-usage requires sessionQuery')
    const startedAt = Date.now()
    const records = await query.listSessions(this.shutdown.signal)
    const mutable = {
      lastStartedAt: startedAt,
      lastFinishedAt: null as number | null,
      sessionsTotal: records.length,
      sessionsScanned: 0,
      eventsImported: 0,
      errors: 0,
    }
    db.setBackfillStatus(mutable)
    let cursor = 0
    const worker = async (): Promise<void> => {
      while (!this.shutdown.signal.aborted) {
        const index = cursor++
        const record = records[index]
        if (record === undefined) return
        try {
          const snapshot = await query.readSession(record.header.id)
          const title = await query.readTitle(record.header.id, this.shutdown.signal)
          const checkpoint = db.capturedThrough(record.header.id as string)
          const folded = foldSessionEvents(record.header.id as string, snapshot.events, checkpoint)
          const inserted = db.importSession(
            metadataFromHeader(snapshot.session, title?.title ?? null),
            folded.usage,
            folded.capturedThroughSeq,
          )
          mutable.eventsImported += inserted
          mutable.errors += folded.diagnostics.length
        } catch (error) {
          if (this.shutdown.signal.aborted || isAbort(error)) return
          mutable.errors += 1
        } finally {
          mutable.sessionsScanned += 1
          db.setBackfillStatus(mutable)
        }
      }
    }
    await Promise.all(Array.from(
      { length: Math.min(this.config.backfillConcurrency, Math.max(records.length, 1)) },
      () => worker(),
    ))
    if (!this.shutdown.signal.aborted) mutable.lastFinishedAt = Date.now()
    db.setBackfillStatus(mutable)
    return db.getBackfillStatus(false)
  }

  private requireDatabase(): CostUsageDatabase {
    if (this.database === undefined) throw new Error('cost-usage service is not initialized')
    return this.database
  }
}

function resolveConfig(config: Config): ResolvedConfig {
  const backfillConcurrency = config.backfillConcurrency ?? 4
  if (!Number.isSafeInteger(backfillConcurrency) || backfillConcurrency < 1 || backfillConcurrency > 16) {
    throw new TypeError('backfillConcurrency must be a safe integer from 1 through 16')
  }
  return Object.freeze({
    databasePath: config.databasePath ?? dshHomePath('cost-usage', 'ledger.sqlite'),
    backfillConcurrency,
    autoBackfill: config.autoBackfill ?? true,
  })
}

function metadataFromHeader(header: SessionHeader, title: string | null): SessionMetadataInput {
  return Object.freeze({
    sessionId: header.id as string,
    createdAt: header.createdAt,
    title,
    cwd: header.cwd ?? null,
    parentSession: header.parentSession as string | undefined ?? null,
    delegationDepth: header.delegationDepth ?? null,
  })
}

function isAbort(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error
    && (error as { name?: unknown }).name === 'AbortError'
}

export default CostUsageService
