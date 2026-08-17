// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-web-react'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { BackfillStatus, DashboardReport, PricingRule, SessionPage } from '@dsh-plugins/cost-usage/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CostUsageController } from '../src/client/controller.ts'
import type { CostUsageRemote } from '../src/client/controller.ts'
import { CostUsageSection } from '../src/client/CostUsageSection.tsx'
import { pricingInput } from '../src/client/OperationsPanel.tsx'
import { en } from '../src/client/locales.ts'

const ok = <T,>(value: T): RemoteResult<T> => ({ ok: true, value })
const dashboard: DashboardReport = {
  filter: { startTime: 0, endTime: 100 },
  totals: {
    inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
    totalTokens: 0, knownCostUsd: 0, pricedTokens: 0, unpricedTokens: 0, coverage: null,
  },
  daily: [], models: [],
}
const sessions: SessionPage = { page: 0, pageSize: 25, totalRows: 0, rows: [] }
const status: BackfillStatus = {
  running: false, lastStartedAt: null, lastFinishedAt: null,
  sessionsTotal: 2, sessionsScanned: 2, eventsImported: 4, errors: 0,
}

function api(): CostUsageRemote {
  return {
    dashboard: vi.fn(async () => ok(dashboard)),
    sessions: vi.fn(async () => ok(sessions)),
    pricing: vi.fn(async () => ok([] as readonly PricingRule[])),
    putPricing: vi.fn(async request => ok({ id: 1, ...request, createdAt: 1, updatedAt: 1 } as PricingRule)),
    deletePricing: vi.fn(async () => ok({ deleted: true })),
    backfill: vi.fn(async () => ok(status)),
    backfillStatus: vi.fn(async () => ok(status)),
    exportCsv: vi.fn(async () => ok({ filename: 'usage.csv', content: 'header\r\n' })),
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('pricingInput', () => {
  it('omits empty buckets and retains explicit zero rates', () => {
    expect(pricingInput({
      providerPattern: ' deepseek ', modelPattern: '*', inputRate: '0', outputRate: '',
      cacheReadRate: '', cacheWriteRate: '',
    })).toEqual({ providerPattern: 'deepseek', modelPattern: '*', inputUsdPerMillion: 0 })
  })

  it('rejects missing and invalid rates before calling Host', () => {
    const base = {
      providerPattern: '*', modelPattern: '*', inputRate: '', outputRate: '',
      cacheReadRate: '', cacheWriteRate: '',
    }
    expect(() => pricingInput(base)).toThrow(/one rate/)
    expect(() => pricingInput({ ...base, inputRate: '-1' })).toThrow(/nonnegative/)
  })
})

describe('operations controls', () => {
  it('saves a pricing rule and refreshes estimates', async () => {
    const remote = api()
    const controller = new CostUsageController(remote, { now: () => 100 })
    render(<CostUsageSection controller={controller} useSnapshot={bindSnapshotSelector(controller)} t={key => en[key]} />)
    await screen.findByText(en.noRules)
    fireEvent.change(screen.getByLabelText(en.providerPattern), { target: { value: 'deepseek' } })
    fireEvent.change(screen.getByLabelText(en.modelPattern), { target: { value: 'chat' } })
    fireEvent.change(screen.getByLabelText(en.inputRate), { target: { value: '1.5' } })
    fireEvent.click(screen.getByRole('button', { name: en.saveRule }))
    await waitFor(() => {
      expect(remote.putPricing).toHaveBeenCalledWith({
        providerPattern: 'deepseek', modelPattern: 'chat', inputUsdPerMillion: 1.5,
      })
    })
    expect(remote.dashboard).toHaveBeenCalledTimes(2)
    controller.dispose()
  })

  it('runs backfill and downloads the current filtered CSV', async () => {
    const remote = api()
    const controller = new CostUsageController(remote, { now: () => 100 })
    const createObjectURL = vi.fn(() => 'blob:test')
    const revokeObjectURL = vi.fn()
    Object.defineProperties(URL, {
      createObjectURL: { configurable: true, value: createObjectURL },
      revokeObjectURL: { configurable: true, value: revokeObjectURL },
    })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    render(<CostUsageSection controller={controller} useSnapshot={bindSnapshotSelector(controller)} t={key => en[key]} />)
    await screen.findByText(en.noRules)
    fireEvent.click(screen.getByRole('button', { name: en.runBackfill }))
    await waitFor(() => { expect(remote.backfill).toHaveBeenCalledTimes(1) })
    fireEvent.click(screen.getByRole('button', { name: en.exportCsv }))
    await waitFor(() => { expect(remote.exportCsv).toHaveBeenCalledTimes(1) })
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(click).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:test')
    controller.dispose()
  })
})
