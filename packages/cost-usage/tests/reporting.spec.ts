import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CostUsageDatabase } from '../src/database.ts'
import { buildCsvExport, buildDashboardReport, buildSessionPage, validateReportFilter } from '../src/reporting.ts'
import type { SessionMetadataInput, UsageEventInput } from '../src/types.ts'

const DAY = 86_400_000
const JAN_1 = Date.UTC(2026, 0, 1)
let db: CostUsageDatabase

beforeEach(async () => {
  db = await CostUsageDatabase.open(':memory:')
  seedSession({
    sessionId: 's1', createdAt: JAN_1 - DAY, title: 'First', cwd: null,
    parentSession: null, delegationDepth: null,
  }, [
    sample('s1', 1, JAN_1 + 1_000, 'chunk', 'deepseek', 'chat', 100, 10, 0, 0),
    sample('s1', 2, JAN_1 + 2_000, 'message', 'deepseek', 'chat', 120, 20, 0, 0),
  ])
  seedSession({
    sessionId: 's2', createdAt: JAN_1, title: 'Second', cwd: null,
    parentSession: null, delegationDepth: 1,
  }, [sample('s2', 1, JAN_1 + 2 * DAY + 1_000, 'message', 'openai', 'gpt', 200, 30, 0, 0)])
  db.putPricingRule({
    providerPattern: 'deepseek', modelPattern: 'chat',
    inputUsdPerMillion: 1, outputUsdPerMillion: 2,
  }, 100)
})
afterEach(() => db.close())

function sample(
  sessionId: string,
  eventSeq: number,
  eventTime: number,
  sampleKind: 'chunk' | 'message',
  provider: string,
  model: string,
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number,
): UsageEventInput {
  return {
    sessionId, eventSeq, eventTime, sampleKind, provider, model,
    turn: 0, step: 0, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
  }
}

function seedSession(metadata: SessionMetadataInput, rows: readonly UsageEventInput[]): void {
  db.upsertSession(metadata)
  for (const row of rows) db.insertUsage(row)
}

const filter = { startTime: JAN_1, endTime: JAN_1 + 3 * DAY }

describe('dashboard reporting', () => {
  it('uses the latest sample per session turn and step', () => {
    const report = buildDashboardReport(db, filter)
    expect(report.totals).toMatchObject({
      inputTokens: 320,
      outputTokens: 50,
      totalTokens: 370,
      pricedTokens: 140,
      unpricedTokens: 230,
    })
    expect(report.totals.knownCostUsd).toBeCloseTo(0.00016)
    expect(report.totals.coverage).toBeCloseTo(140 / 370)
  })

  it('fills zero-usage UTC days and sorts model rows by tokens', () => {
    const report = buildDashboardReport(db, filter)
    expect(report.daily.map(row => [row.date, row.totalTokens])).toEqual([
      ['2026-01-01', 140],
      ['2026-01-02', 0],
      ['2026-01-03', 230],
    ])
    expect(report.models.map(row => [row.provider, row.model, row.totalTokens])).toEqual([
      ['openai', 'gpt', 230],
      ['deepseek', 'chat', 140],
    ])
  })

  it('applies exact provider, model, and session filters', () => {
    expect(buildDashboardReport(db, { ...filter, provider: 'deepseek' }).totals.totalTokens).toBe(140)
    expect(buildDashboardReport(db, { ...filter, model: 'gpt' }).totals.totalTokens).toBe(230)
    expect(buildDashboardReport(db, { ...filter, sessionId: 's1' }).totals.totalTokens).toBe(140)
  })

  it('recalculates historical estimates from current rules', () => {
    const before = buildDashboardReport(db, filter).totals.knownCostUsd
    db.putPricingRule({
      providerPattern: 'deepseek', modelPattern: 'chat',
      inputUsdPerMillion: 10, outputUsdPerMillion: 20,
    }, 200)
    expect(buildDashboardReport(db, filter).totals.knownCostUsd).toBeCloseTo(before * 10)
  })

  it('rejects invalid ranges and blank filters', () => {
    expect(() => validateReportFilter({ startTime: 10, endTime: 10 })).toThrow(/greater/)
    expect(() => validateReportFilter({ ...filter, provider: ' ' })).toThrow(/blank/)
    expect(() => validateReportFilter({ startTime: 0, endTime: 3_661 * DAY })).toThrow(/exceed/)
  })
})

describe('session pagination', () => {
  it('uses stable total-token order and page boundaries', () => {
    const first = buildSessionPage(db, { ...filter, page: 0, pageSize: 1 })
    const second = buildSessionPage(db, { ...filter, page: 1, pageSize: 1 })
    expect(first.totalRows).toBe(2)
    expect(first.rows[0]).toMatchObject({ sessionId: 's2', totalTokens: 230 })
    expect(second.rows[0]).toMatchObject({ sessionId: 's1', totalTokens: 140 })
  })

  it('validates pagination', () => {
    expect(() => buildSessionPage(db, { ...filter, page: -1, pageSize: 10 })).toThrow(/page/)
    expect(() => buildSessionPage(db, { ...filter, page: 0, pageSize: 101 })).toThrow(/pageSize/)
  })
})

describe('CSV export', () => {
  it('uses canonical filtered rows and RFC 4180 quoting', () => {
    db.upsertSession({
      sessionId: 's1', createdAt: JAN_1 - DAY, title: 'A, "quoted"\nname', cwd: null,
      parentSession: null, delegationDepth: null,
    })
    const exported = buildCsvExport(db, { ...filter, sessionId: 's1' }, JAN_1 + 4 * DAY)
    expect(exported.filename).toBe('dsh-cost-usage-2026-01-05.csv')
    expect(exported.content).toContain('2026-01-01,s1,"A, ""quoted""\nname",deepseek,chat,120,20,0,0,0.00016,1\r\n')
    expect(exported.content).not.toContain(',100,10,')
  })
})
