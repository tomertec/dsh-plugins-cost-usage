import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {
  BackfillStatus,
  CsvExport,
  DashboardReport,
  PricingRule,
  SessionPage,
} from '@dsh-plugins/cost-usage/types'
import { CostUsageController } from '../src/client/controller.ts'
import type { CostUsageRemote } from '../src/client/controller.ts'

const ok = <T>(value: T): RemoteResult<T> => ({ ok: true, value })
const totals = {
  inputTokens: 10,
  outputTokens: 2,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 12,
  knownCostUsd: 0,
  pricedTokens: 0,
  unpricedTokens: 12,
  coverage: 0,
}
const dashboard: DashboardReport = {
  filter: { startTime: 0, endTime: 10 },
  totals,
  daily: [],
  models: [],
}
const sessions: SessionPage = { page: 0, pageSize: 25, totalRows: 0, rows: [] }
const backfill: BackfillStatus = {
  running: false,
  lastStartedAt: null,
  lastFinishedAt: null,
  sessionsTotal: 0,
  sessionsScanned: 0,
  eventsImported: 0,
  errors: 0,
}

function remote(): CostUsageRemote {
  return {
    dashboard: vi.fn(async () => ok(dashboard)),
    sessions: vi.fn(async request => ok({ ...sessions, page: request.page, pageSize: request.pageSize })),
    pricing: vi.fn(async () => ok([] as readonly PricingRule[])),
    putPricing: vi.fn(async request => ok({ id: 1, ...request, createdAt: 1, updatedAt: 1 } as PricingRule)),
    deletePricing: vi.fn(async () => ok({ deleted: true })),
    backfill: vi.fn(async () => ok(backfill)),
    backfillStatus: vi.fn(async () => ok(backfill)),
    exportCsv: vi.fn(async () => ok({ filename: 'usage.csv', content: 'header\r\n' } satisfies CsvExport)),
  }
}

afterEach(() => vi.useRealTimers())

describe('CostUsageController', () => {
  it('loads one immutable view and collapses concurrent refreshes', async () => {
    const api = remote()
    const controller = new CostUsageController(api, { now: () => 10_000 })
    const changes = vi.fn()
    controller.subscribe(changes)
    const first = controller.refresh()
    const second = controller.refresh()
    expect(second).toBe(first)
    await expect(first).resolves.toEqual({ ok: true })
    expect(controller.getSnapshot()).toMatchObject({
      status: 'ready', refreshing: false, dashboard, sessions,
      lastUpdatedAt: 10_000, error: null,
    })
    expect(api.dashboard).toHaveBeenCalledTimes(1)
    expect(changes).toHaveBeenCalledTimes(2)
    controller.dispose()
  })

  it('polls every five seconds only after the first successful load', async () => {
    vi.useFakeTimers()
    const api = remote()
    const controller = new CostUsageController(api, { now: () => 10_000 })
    await controller.refresh()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(api.dashboard).toHaveBeenCalledTimes(2)
    controller.dispose()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(api.dashboard).toHaveBeenCalledTimes(2)
  })

  it('ignores stale replies when the filter changes during a load', async () => {
    const api = remote()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    vi.mocked(api.dashboard).mockImplementationOnce(async () => {
      await gate
      return ok(dashboard)
    })
    const controller = new CostUsageController(api, { now: () => 10_000 })
    const first = controller.refresh()
    const next = controller.setFilter({ startTime: 100, endTime: 200, provider: 'deepseek' })
    release()
    await first
    await next
    expect(api.dashboard).toHaveBeenCalledTimes(2)
    expect(controller.getSnapshot().filter).toEqual({
      startTime: 100, endTime: 200, provider: 'deepseek',
    })
    controller.dispose()
  })

  it('preserves cached data and publishes a carrier failure', async () => {
    const api = remote()
    const controller = new CostUsageController(api, { now: () => 10_000 })
    await controller.refresh()
    vi.mocked(api.dashboard).mockResolvedValueOnce({
      ok: false,
      error: { code: 'unavailable', message: 'host offline', details: {} },
    })
    await expect(controller.refresh()).resolves.toEqual({
      ok: false,
      error: { code: 'remote', message: 'unavailable: host offline' },
    })
    expect(controller.getSnapshot()).toMatchObject({
      status: 'ready', dashboard, error: 'unavailable: host offline', refreshing: false,
    })
    controller.dispose()
  })

  it('recalculates displayed estimates after serialized pricing mutations', async () => {
    const api = remote()
    const controller = new CostUsageController(api, { now: () => 10_000 })
    await controller.refresh()
    const result = await controller.putPricing({
      providerPattern: '*', modelPattern: '*', inputUsdPerMillion: 1,
    })
    expect(result).toEqual({ ok: true })
    expect(api.putPricing).toHaveBeenCalledTimes(1)
    expect(api.dashboard).toHaveBeenCalledTimes(2)
    await controller.deletePricing(1)
    expect(api.deletePricing).toHaveBeenCalledWith({ id: 1 })
    expect(api.dashboard).toHaveBeenCalledTimes(3)
    controller.dispose()
  })

  it('backfills, exports the current filter, and validates local pagination', async () => {
    const api = remote()
    const controller = new CostUsageController(api, { now: () => 10_000 })
    await controller.refresh()
    await expect(controller.setPage(-1)).resolves.toMatchObject({ ok: false, error: { code: 'invalid-page' } })
    await expect(controller.setPageSize(101)).resolves.toMatchObject({ ok: false, error: { code: 'invalid-page-size' } })
    await expect(controller.startBackfill()).resolves.toEqual({ ok: true })
    await expect(controller.exportCsv()).resolves.toEqual({ filename: 'usage.csv', content: 'header\r\n' })
    expect(api.exportCsv).toHaveBeenCalledWith(controller.getSnapshot().filter)
    controller.dispose()
  })

  it('refuses mutation and loading work after disposal', async () => {
    const api = remote()
    const controller = new CostUsageController(api, { now: () => 10_000 })
    controller.dispose()
    await expect(controller.refresh()).resolves.toMatchObject({ ok: false, error: { code: 'disposed' } })
    await expect(controller.startBackfill()).resolves.toMatchObject({ ok: false, error: { code: 'disposed' } })
    await expect(controller.exportCsv()).rejects.toThrow(/disposed/)
    expect(api.dashboard).not.toHaveBeenCalled()
  })
})
