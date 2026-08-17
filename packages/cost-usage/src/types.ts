/** JSON-safe contracts shared by the Host ledger and browser dashboard. */

export interface UsageBuckets {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
}

export interface PricingRates {
  readonly inputUsdPerMillion?: number
  readonly outputUsdPerMillion?: number
  readonly cacheReadUsdPerMillion?: number
  readonly cacheWriteUsdPerMillion?: number
}

export interface PricingRuleInput extends PricingRates {
  readonly providerPattern: string
  readonly modelPattern: string
}

export interface PricingRule extends PricingRuleInput {
  readonly id: number
  readonly updatedAt: number
}

export interface PriceResult {
  readonly knownCostUsd: number
  readonly pricedTokens: number
  readonly unpricedTokens: number
  /** Priced token share from 0 through 1; null when there is no usage. */
  readonly coverage: number | null
}

export interface UsageTotals extends UsageBuckets, PriceResult {
  readonly totalTokens: number
}

export interface ReportFilter {
  /** Inclusive Unix epoch milliseconds. */
  readonly startTime: number
  /** Exclusive Unix epoch milliseconds. */
  readonly endTime: number
  readonly provider?: string
  readonly model?: string
  readonly sessionId?: string
}

export type DashboardRequest = ReportFilter

export interface DailyUsagePoint extends UsageTotals {
  /** UTC calendar date in YYYY-MM-DD form. */
  readonly date: string
}

export interface ModelUsageRow extends UsageTotals {
  readonly provider: string | null
  readonly model: string | null
}

export interface DashboardReport {
  readonly filter: ReportFilter
  readonly totals: UsageTotals
  readonly daily: readonly DailyUsagePoint[]
  readonly models: readonly ModelUsageRow[]
}

export interface SessionPageRequest extends ReportFilter {
  readonly page: number
  readonly pageSize: number
}

export interface SessionUsageRow extends UsageTotals {
  readonly sessionId: string
  readonly title: string | null
  readonly createdAt: number
  readonly lastUsedAt: number
}

export interface SessionPage {
  readonly page: number
  readonly pageSize: number
  readonly totalRows: number
  readonly rows: readonly SessionUsageRow[]
}

export interface BackfillStatus {
  readonly running: boolean
  readonly lastStartedAt: number | null
  readonly lastFinishedAt: number | null
  readonly sessionsTotal: number
  readonly sessionsScanned: number
  readonly eventsImported: number
  readonly errors: number
}

export interface CsvExport {
  readonly filename: string
  readonly content: string
}

export interface UsageEventInput extends UsageBuckets {
  readonly sessionId: string
  readonly eventSeq: number
  readonly turn: number
  readonly step: number
  readonly sampleKind: 'chunk' | 'message'
  readonly eventTime: number
  readonly provider: string | null
  readonly model: string | null
}

export interface SessionMetadataInput {
  readonly sessionId: string
  readonly createdAt: number
  readonly title: string | null
  readonly cwd: string | null
  readonly parentSession: string | null
  readonly delegationDepth: number | null
}

export interface GroupedUsage extends UsageBuckets {
  readonly date: string
  readonly sessionId: string
  readonly title: string | null
  readonly sessionCreatedAt: number
  readonly lastUsedAt: number
  readonly provider: string | null
  readonly model: string | null
}

export interface CollectorDiagnostic {
  readonly sessionId: string
  readonly eventSeq: number
  readonly code: 'invalid-usage'
  readonly message: string
}
