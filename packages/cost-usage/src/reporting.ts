import { CostUsageDatabase } from './database.ts'
import { priceUsage, selectPricingRule } from './pricing.ts'
import type {
  CsvExport,
  DailyUsagePoint,
  DashboardReport,
  DashboardRequest,
  GroupedUsage,
  ModelUsageRow,
  ReportFilter,
  SessionPage,
  SessionPageRequest,
  SessionUsageRow,
  UsageBuckets,
  UsageTotals,
} from './types.ts'

const DAY_MS = 86_400_000
const MAX_RANGE_DAYS = 3_660

interface MutableTotals {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  knownCostUsd: number
  pricedTokens: number
  unpricedTokens: number
}

/** Validate and detach one dashboard filter. */
export function validateReportFilter(input: ReportFilter): ReportFilter {
  if (!Number.isSafeInteger(input.startTime) || input.startTime < 0) {
    throw new TypeError('startTime must be nonnegative epoch milliseconds')
  }
  if (!Number.isSafeInteger(input.endTime) || input.endTime <= input.startTime) {
    throw new TypeError('endTime must be greater than startTime')
  }
  if (input.endTime - input.startTime > MAX_RANGE_DAYS * DAY_MS) {
    throw new TypeError(`report range must not exceed ${MAX_RANGE_DAYS} days`)
  }
  return Object.freeze({
    startTime: input.startTime,
    endTime: input.endTime,
    ...optionalFilter('provider', input.provider),
    ...optionalFilter('model', input.model),
    ...optionalFilter('sessionId', input.sessionId),
  })
}

/** Build summary, UTC daily trend, and provider/model breakdowns. */
export function buildDashboardReport(
  database: CostUsageDatabase,
  request: DashboardRequest,
): DashboardReport {
  const filter = validateReportFilter(request)
  const groups = database.queryGroupedUsage(filter)
  const rules = database.listPricingRules()
  const totals = emptyMutable()
  const daily = new Map<string, MutableTotals>()
  const models = new Map<string, { provider: string | null; model: string | null; totals: MutableTotals }>()
  for (const group of groups) {
    const priced = priceUsage(group, selectPricingRule(rules, group.provider, group.model))
    addGroup(totals, group, priced)
    const day = daily.get(group.date) ?? emptyMutable()
    addGroup(day, group, priced)
    daily.set(group.date, day)
    const key = `${group.provider ?? '\u0000'}\u0001${group.model ?? '\u0000'}`
    const model = models.get(key) ?? { provider: group.provider, model: group.model, totals: emptyMutable() }
    addGroup(model.totals, group, priced)
    models.set(key, model)
  }
  const dailyRows: DailyUsagePoint[] = []
  for (const date of dateRange(filter.startTime, filter.endTime)) {
    dailyRows.push(Object.freeze({ date, ...finalize(daily.get(date) ?? emptyMutable()) }))
  }
  const modelRows: ModelUsageRow[] = [...models.values()].map(item => Object.freeze({
    provider: item.provider,
    model: item.model,
    ...finalize(item.totals),
  })).sort((left, right) => right.totalTokens - left.totalTokens
    || compareNullable(left.provider, right.provider)
    || compareNullable(left.model, right.model))
  return Object.freeze({
    filter,
    totals: finalize(totals),
    daily: Object.freeze(dailyRows),
    models: Object.freeze(modelRows),
  })
}

/** Build a stable, paginated session summary. */
export function buildSessionPage(
  database: CostUsageDatabase,
  request: SessionPageRequest,
): SessionPage {
  if (!Number.isSafeInteger(request.page) || request.page < 0) throw new TypeError('page must be nonnegative')
  if (!Number.isSafeInteger(request.pageSize) || request.pageSize < 1 || request.pageSize > 100) {
    throw new TypeError('pageSize must be from 1 through 100')
  }
  const filter = validateReportFilter(request)
  const rules = database.listPricingRules()
  const sessions = new Map<string, {
    title: string | null
    createdAt: number
    lastUsedAt: number
    totals: MutableTotals
  }>()
  for (const group of database.queryGroupedUsage(filter)) {
    const session = sessions.get(group.sessionId) ?? {
      title: group.title,
      createdAt: group.sessionCreatedAt,
      lastUsedAt: group.lastUsedAt,
      totals: emptyMutable(),
    }
    session.lastUsedAt = Math.max(session.lastUsedAt, group.lastUsedAt)
    addGroup(session.totals, group, priceUsage(group, selectPricingRule(rules, group.provider, group.model)))
    sessions.set(group.sessionId, session)
  }
  const all: SessionUsageRow[] = [...sessions].map(([sessionId, value]) => Object.freeze({
    sessionId,
    title: value.title,
    createdAt: value.createdAt,
    lastUsedAt: value.lastUsedAt,
    ...finalize(value.totals),
  })).sort((left, right) => right.totalTokens - left.totalTokens
    || right.lastUsedAt - left.lastUsedAt
    || left.sessionId.localeCompare(right.sessionId))
  const start = request.page * request.pageSize
  return Object.freeze({
    page: request.page,
    pageSize: request.pageSize,
    totalRows: all.length,
    rows: Object.freeze(all.slice(start, start + request.pageSize)),
  })
}

/** Export canonical grouped usage with the same filter and pricing semantics. */
export function buildCsvExport(
  database: CostUsageDatabase,
  request: DashboardRequest,
  now = Date.now(),
): CsvExport {
  const filter = validateReportFilter(request)
  if (!Number.isSafeInteger(now) || now < 0) throw new TypeError('now must be epoch milliseconds')
  const rules = database.listPricingRules()
  const rows = [[
    'date', 'session_id', 'title', 'provider', 'model', 'input_tokens', 'output_tokens',
    'cache_read_tokens', 'cache_write_tokens', 'known_cost_usd', 'pricing_coverage',
  ]]
  for (const group of database.queryGroupedUsage(filter)) {
    const priced = priceUsage(group, selectPricingRule(rules, group.provider, group.model))
    rows.push([
      group.date,
      group.sessionId,
      group.title ?? '',
      group.provider ?? '',
      group.model ?? '',
      String(group.inputTokens),
      String(group.outputTokens),
      String(group.cacheReadTokens),
      String(group.cacheWriteTokens),
      formatDecimal(priced.knownCostUsd),
      priced.coverage === null ? '' : formatDecimal(priced.coverage),
    ])
  }
  const content = `${rows.map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`
  return Object.freeze({
    filename: `dsh-cost-usage-${utcDate(now)}.csv`,
    content,
  })
}

function emptyMutable(): MutableTotals {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    knownCostUsd: 0,
    pricedTokens: 0,
    unpricedTokens: 0,
  }
}

function addGroup(
  target: MutableTotals,
  usage: UsageBuckets,
  priced: { knownCostUsd: number; pricedTokens: number; unpricedTokens: number },
): void {
  target.inputTokens += usage.inputTokens
  target.outputTokens += usage.outputTokens
  target.cacheReadTokens += usage.cacheReadTokens
  target.cacheWriteTokens += usage.cacheWriteTokens
  target.knownCostUsd += priced.knownCostUsd
  target.pricedTokens += priced.pricedTokens
  target.unpricedTokens += priced.unpricedTokens
}

function finalize(value: MutableTotals): UsageTotals {
  const totalTokens = value.inputTokens + value.outputTokens
    + value.cacheReadTokens + value.cacheWriteTokens
  return Object.freeze({
    inputTokens: value.inputTokens,
    outputTokens: value.outputTokens,
    cacheReadTokens: value.cacheReadTokens,
    cacheWriteTokens: value.cacheWriteTokens,
    totalTokens,
    knownCostUsd: value.knownCostUsd,
    pricedTokens: value.pricedTokens,
    unpricedTokens: value.unpricedTokens,
    coverage: totalTokens === 0 ? null : value.pricedTokens / totalTokens,
  })
}

function optionalFilter<K extends 'provider' | 'model' | 'sessionId'>(
  key: K,
  value: string | undefined,
): Partial<Record<K, string>> {
  if (value === undefined) return {}
  const normalized = value.trim()
  if (normalized.length === 0) throw new TypeError(`${key} must not be blank`)
  return { [key]: normalized } as Partial<Record<K, string>>
}

function dateRange(startTime: number, endTime: number): readonly string[] {
  const result: string[] = []
  let cursor = Math.floor(startTime / DAY_MS) * DAY_MS
  while (cursor < endTime) {
    result.push(utcDate(cursor))
    cursor += DAY_MS
  }
  return result
}

function utcDate(time: number): string {
  return new Date(time).toISOString().slice(0, 10)
}

function compareNullable(left: string | null, right: string | null): number {
  return (left ?? '').localeCompare(right ?? '')
}

function formatDecimal(value: number): string {
  return value.toFixed(10).replace(/\.?0+$/, '') || '0'
}

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}
