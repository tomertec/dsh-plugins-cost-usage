import { Context, Service } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CostUsageService } from '../src/index.ts'

let service: CostUsageService
beforeEach(async () => {
  const ctx = new Context()
  ctx.provide('sessionQuery', {
    listSessions: async () => [],
    readSession: async () => { throw new Error('not found') },
    readTitle: async () => undefined,
  } as never)
  service = new CostUsageService(ctx, { databasePath: ':memory:', autoBackfill: false })
  await (service as unknown as { [Service.init](): Promise<void> })[Service.init]()
  const header: SessionHeader = { version: 0, id: SessionId('remote-session'), createdAt: 1 }
  const route = {
    type: 'request/context', seq: 0, time: 1,
    data: { provider: 'deepseek', model: 'chat' },
  } as SessionEvent
  const response = {
    type: 'assistant/message', seq: 1, time: 2,
    data: {
      turn: 0, step: 0, message: { role: 'assistant', content: [] },
      usage: { inputTokens: 100, outputTokens: 20 },
    },
    surfaceOp: 'append',
  } as unknown as SessionEvent
  const session = { id: header.id, header, events: [route, response] } as unknown as Session
  service.collectEvent(session, response)
})
afterEach(async () => service.close())

const range = { startTime: 0, endTime: 1_000 }

describe('CostUsageService Remote methods', () => {
  it('returns detached dashboard and session report values', async () => {
    await expect(service.dashboard(range)).resolves.toMatchObject({
      totals: { totalTokens: 120, unpricedTokens: 120 },
    })
    await expect(service.sessions({ ...range, page: 0, pageSize: 10 })).resolves.toMatchObject({
      totalRows: 1,
      rows: [{ sessionId: 'remote-session', totalTokens: 120 }],
    })
  })

  it('creates, replaces, lists, and deletes pricing rules', async () => {
    const created = await service.putPricing({
      providerPattern: 'deepseek', modelPattern: 'chat', inputUsdPerMillion: 1,
    })
    expect(await service.pricing()).toEqual([created])
    expect((await service.dashboard(range)).totals.pricedTokens).toBe(100)
    await expect(service.deletePricing({ id: created.id })).resolves.toEqual({ deleted: true })
    await expect(service.deletePricing({ id: created.id })).resolves.toEqual({ deleted: false })
  })

  it('exposes shared backfill status and CSV export', async () => {
    await expect(service.backfill()).resolves.toMatchObject({ running: false, sessionsTotal: 0 })
    await expect(service.backfillStatus()).resolves.toMatchObject({ running: false })
    await expect(service.exportCsv(range)).resolves.toMatchObject({
      filename: expect.stringMatching(/^dsh-cost-usage-\d{4}-\d{2}-\d{2}\.csv$/),
      content: expect.stringContaining('remote-session'),
    })
  })

  it('rejects invalid strict business inputs before persistence', async () => {
    await expect(service.putPricing({
      providerPattern: '*', modelPattern: '*', inputUsdPerMillion: -1,
    })).rejects.toThrow(/nonnegative/)
    await expect(service.sessions({ ...range, page: 0, pageSize: 101 })).rejects.toThrow(/pageSize/)
  })
})
