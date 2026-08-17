// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-web-react'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { BackfillStatus, DashboardReport, PricingRule, SessionPage } from '@dsh-plugins/cost-usage/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CostUsageController } from '../src/client/controller.ts'
import type { CostUsageRemote } from '../src/client/controller.ts'
import { CostUsageSection } from '../src/client/CostUsageSection.tsx'
import { apply, inject } from '../src/client/index.ts'
import { en } from '../src/client/locales.ts'

const ok = <T,>(value: T): RemoteResult<T> => ({ ok: true, value })
const backfill: BackfillStatus = {
  running: false, lastStartedAt: null, lastFinishedAt: null,
  sessionsTotal: 0, sessionsScanned: 0, eventsImported: 0, errors: 0,
}
const emptyPage: SessionPage = { page: 0, pageSize: 25, totalRows: 0, rows: [] }

function report(totalTokens = 0, pricedTokens = 0): DashboardReport {
  const unpricedTokens = totalTokens - pricedTokens
  return {
    filter: { startTime: 0, endTime: 100 },
    totals: {
      inputTokens: totalTokens,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens,
      knownCostUsd: pricedTokens / 1_000_000,
      pricedTokens,
      unpricedTokens,
      coverage: totalTokens === 0 ? null : pricedTokens / totalTokens,
    },
    daily: totalTokens === 0 ? [] : [{
      date: '2026-01-01', inputTokens: totalTokens, outputTokens: 0,
      cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens,
      knownCostUsd: pricedTokens / 1_000_000, pricedTokens, unpricedTokens,
      coverage: pricedTokens / totalTokens,
    }],
    models: [],
  }
}

function remote(data = report()): CostUsageRemote {
  return {
    dashboard: vi.fn(async () => ok(data)),
    sessions: vi.fn(async request => ok({ ...emptyPage, page: request.page, pageSize: request.pageSize })),
    pricing: vi.fn(async () => ok([] as readonly PricingRule[])),
    putPricing: vi.fn(async request => ok({ id: 1, ...request, createdAt: 1, updatedAt: 1 } as PricingRule)),
    deletePricing: vi.fn(async () => ok({ deleted: true })),
    backfill: vi.fn(async () => ok(backfill)),
    backfillStatus: vi.fn(async () => ok(backfill)),
    exportCsv: vi.fn(async () => ok({ filename: 'usage.csv', content: '' })),
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('CostUsageSection', () => {
  it('renders the empty ledger without representing unknown price as zero dollars', async () => {
    const controller = new CostUsageController(remote(), { now: () => 100 })
    render(<CostUsageSection controller={controller} useSnapshot={bindSnapshotSelector(controller)} t={key => en[key]} />)
    await waitFor(() => { expect(screen.getByText(en.noUsage)).toBeTruthy() })
    expect(screen.getAllByText(en.unavailable).length).toBeGreaterThan(0)
    expect(screen.queryByText('$0.00')).toBeNull()
    controller.dispose()
  })

  it('labels known cost as estimated and renders token totals', async () => {
    const controller = new CostUsageController(remote(report(1_200, 1_000)), { now: () => 100 })
    render(<CostUsageSection controller={controller} useSnapshot={bindSnapshotSelector(controller)} t={key => en[key]} />)
    await waitFor(() => { expect(screen.getByText('1,200')).toBeTruthy() })
    expect(screen.getByText(en.estimatedCost)).toBeTruthy()
    expect(screen.getByLabelText('Daily token chart')).toBeTruthy()
    controller.dispose()
  })
})

describe('browser plugin registration', () => {
  it('registers an additive settings section at order 12', () => {
    const api = remote()
    const register = vi.fn(() => () => undefined)
    const localeRegister = vi.fn(() => () => undefined)
    const context = {
      remote: { costUsage: api },
      locale: { register: localeRegister, bind: () => (key: keyof typeof en) => en[key] },
      effect: (setup: () => unknown) => setup(),
      slots: {
        inject: (_name: string, setup: () => unknown) => setup(),
        register,
      },
    }
    apply(context as never)
    expect(inject).toEqual(['slots', 'locale', 'remote', 'remote.costUsage'])
    expect(register).toHaveBeenCalledWith(expect.objectContaining({
      name: 'settings.section', id: 'cost-usage', order: 12,
    }), CostUsageSection)
    expect(localeRegister).toHaveBeenCalledTimes(1)
  })
})
