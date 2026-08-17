import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {
  BackfillStatus,
  CsvExport,
  DashboardReport,
  DashboardRequest,
  PricingRule,
  PricingRuleInput,
  SessionPage,
  SessionPageRequest,
} from '@dsh-plugins/cost-usage/types'

const REFRESH_INTERVAL_MS = 5_000
const DEFAULT_RANGE_MS = 30 * 86_400_000

export interface CostUsageRemote {
  dashboard(request: DashboardRequest): Promise<RemoteResult<DashboardReport>>
  sessions(request: SessionPageRequest): Promise<RemoteResult<SessionPage>>
  pricing(): Promise<RemoteResult<readonly PricingRule[]>>
  putPricing(request: PricingRuleInput): Promise<RemoteResult<PricingRule>>
  deletePricing(request: { readonly id: number }): Promise<RemoteResult<{ readonly deleted: boolean }>>
  backfill(): Promise<RemoteResult<BackfillStatus>>
  backfillStatus(): Promise<RemoteResult<BackfillStatus>>
  exportCsv(request: DashboardRequest): Promise<RemoteResult<CsvExport>>
}

export type CostUsageLoadStatus = 'cold' | 'loading' | 'ready' | 'error'

export interface CostUsageView {
  readonly status: CostUsageLoadStatus
  readonly refreshing: boolean
  readonly filter: DashboardRequest
  readonly page: number
  readonly pageSize: number
  readonly dashboard: DashboardReport | null
  readonly sessions: SessionPage | null
  readonly pricing: readonly PricingRule[]
  readonly backfill: BackfillStatus | null
  readonly error: string | null
  readonly lastUpdatedAt: number | null
}

export type CostUsageActionResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }

export interface CostUsageControllerOptions {
  readonly now?: () => number
  readonly refreshIntervalMs?: number
}

const OK: CostUsageActionResult = Object.freeze({ ok: true })

/** Browser-local state and lifecycle around the strict costUsage Remote namespace. */
export class CostUsageController implements HostObservable<CostUsageView> {
  private readonly now: () => number
  private readonly refreshIntervalMs: number
  private readonly listeners = new Set<() => void>()
  private view: CostUsageView
  private generation = 0
  private loadGeneration = -1
  private loadPromise: Promise<CostUsageActionResult> | null = null
  private mutationTail: Promise<void> = Promise.resolve()
  private timer: ReturnType<typeof setInterval> | null = null
  private disposed = false

  constructor(
    private readonly remote: CostUsageRemote,
    options: CostUsageControllerOptions = {},
  ) {
    this.now = options.now ?? Date.now
    this.refreshIntervalMs = options.refreshIntervalMs ?? REFRESH_INTERVAL_MS
    if (!Number.isSafeInteger(this.refreshIntervalMs) || this.refreshIntervalMs < 1) {
      throw new TypeError('refreshIntervalMs must be a positive safe integer')
    }
    const endTime = this.now()
    this.view = Object.freeze({
      status: 'cold',
      refreshing: false,
      filter: Object.freeze({ startTime: Math.max(0, endTime - DEFAULT_RANGE_MS), endTime }),
      page: 0,
      pageSize: 25,
      dashboard: null,
      sessions: null,
      pricing: Object.freeze([]),
      backfill: null,
      error: null,
      lastUpdatedAt: null,
    })
  }

  getSnapshot = (): CostUsageView => this.view

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Load the current filter once, collapsing callers for the same generation. */
  refresh(): Promise<CostUsageActionResult> {
    if (this.disposed) return Promise.resolve(failure('disposed', 'cost usage controller is disposed'))
    const generation = this.generation
    if (this.loadPromise !== null) {
      if (this.loadGeneration === generation) return this.loadPromise
      return this.loadPromise.then(() => this.refresh())
    }
    this.loadGeneration = generation
    const pending = this.load(generation).finally(() => {
      if (this.loadPromise === pending) this.loadPromise = null
    })
    this.loadPromise = pending
    return pending
  }

  /** Replace exact report filters and return to the first session page. */
  setFilter(filter: DashboardRequest): Promise<CostUsageActionResult> {
    const detached = Object.freeze({ ...filter })
    this.generation += 1
    this.publish({ ...this.view, filter: detached, page: 0, error: null })
    return this.refresh()
  }

  /** Move to one zero-based session page. */
  setPage(page: number): Promise<CostUsageActionResult> {
    if (!Number.isSafeInteger(page) || page < 0) {
      return Promise.resolve(failure('invalid-page', 'page must be nonnegative'))
    }
    this.generation += 1
    this.publish({ ...this.view, page, error: null })
    return this.refresh()
  }

  /** Replace the current page size and return to page zero. */
  setPageSize(pageSize: number): Promise<CostUsageActionResult> {
    if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) {
      return Promise.resolve(failure('invalid-page-size', 'page size must be from 1 through 100'))
    }
    this.generation += 1
    this.publish({ ...this.view, page: 0, pageSize, error: null })
    return this.refresh()
  }

  /** Persist a pricing rule, then recalculate all displayed estimates. */
  putPricing(request: PricingRuleInput): Promise<CostUsageActionResult> {
    return this.mutate(async () => {
      unwrap(await this.remote.putPricing(request))
      return this.refreshAfterMutation()
    })
  }

  /** Delete a pricing rule, then recalculate all displayed estimates. */
  deletePricing(id: number): Promise<CostUsageActionResult> {
    return this.mutate(async () => {
      unwrap(await this.remote.deletePricing({ id }))
      return this.refreshAfterMutation()
    })
  }

  /** Start or join historical backfill, then reload the dashboard. */
  startBackfill(): Promise<CostUsageActionResult> {
    return this.mutate(async () => {
      unwrap(await this.remote.backfill())
      return this.refreshAfterMutation()
    })
  }

  /** Export the current filters without altering cached report data. */
  async exportCsv(): Promise<CsvExport> {
    if (this.disposed) throw new Error('cost usage controller is disposed')
    return unwrap(await this.remote.exportCsv(this.view.filter))
  }

  /** Stop polling and prevent stale asynchronous replies from publishing. */
  dispose(): void {
    this.disposed = true
    this.generation += 1
    if (this.timer !== null) clearInterval(this.timer)
    this.timer = null
    this.listeners.clear()
  }

  private async load(generation: number): Promise<CostUsageActionResult> {
    const snapshot = this.view
    this.publish({
      ...snapshot,
      status: snapshot.dashboard === null ? 'loading' : snapshot.status,
      refreshing: snapshot.dashboard !== null,
      error: null,
    })
    try {
      const [dashboard, sessions, pricing, backfill] = await Promise.all([
        this.remote.dashboard(snapshot.filter),
        this.remote.sessions({ ...snapshot.filter, page: snapshot.page, pageSize: snapshot.pageSize }),
        this.remote.pricing(),
        this.remote.backfillStatus(),
      ])
      if (this.disposed || generation !== this.generation) return OK
      this.publish({
        ...this.view,
        status: 'ready',
        refreshing: false,
        dashboard: unwrap(dashboard),
        sessions: unwrap(sessions),
        pricing: Object.freeze([...unwrap(pricing)]),
        backfill: unwrap(backfill),
        error: null,
        lastUpdatedAt: this.now(),
      })
      this.startPolling()
      return OK
    } catch (error) {
      if (this.disposed || generation !== this.generation) return OK
      const message = errorMessage(error)
      this.publish({
        ...this.view,
        status: this.view.dashboard === null ? 'error' : this.view.status,
        refreshing: false,
        error: message,
      })
      return failure('remote', message)
    }
  }

  private mutate(operation: () => Promise<CostUsageActionResult>): Promise<CostUsageActionResult> {
    const guarded = async (): Promise<CostUsageActionResult> => {
      if (this.disposed) return failure('disposed', 'cost usage controller is disposed')
      try {
        return await operation()
      } catch (error) {
        const message = errorMessage(error)
        this.publish({ ...this.view, error: message })
        return failure('remote', message)
      }
    }
    const result = this.mutationTail.then(guarded, guarded)
    this.mutationTail = result.then(() => undefined, () => undefined)
    return result
  }

  private async refreshAfterMutation(): Promise<CostUsageActionResult> {
    this.generation += 1
    return this.refresh()
  }

  private startPolling(): void {
    if (this.timer !== null || this.disposed) return
    this.timer = setInterval(() => { void this.refresh() }, this.refreshIntervalMs)
  }

  private publish(next: CostUsageView): void {
    if (this.disposed) return
    this.view = Object.freeze(next)
    for (const listener of this.listeners) listener()
  }
}

function unwrap<T>(result: RemoteResult<T>): T {
  if (result.ok) return result.value
  throw new Error(`${result.error.code}: ${result.error.message}`)
}

function failure(code: string, message: string): CostUsageActionResult {
  return Object.freeze({ ok: false, error: Object.freeze({ code, message }) })
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'cost usage request failed'
}
